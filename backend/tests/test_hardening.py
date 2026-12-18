"""The protections added in the hardening pass: real client addresses behind
a proxy, AI and PIN budgets, timestamp hygiene, upload limits, decompression
bombs, retention and response headers."""
import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import security, store
from app.inference.detector import Detector, InvalidImageError
from app.main import app, apply_retention
from app.routes import uploads


def _run(learner_id: str, **extra) -> dict:
    body = {"learner_id": learner_id, "started_at": "2026-11-12T10:00:00Z",
            "ended_at": "2026-11-12T10:20:00Z", "completed": True, "stations_completed": 5, "events": []}
    body.update(extra)
    return body


# ---- client address -------------------------------------------------------------

class _Req:
    def __init__(self, xff=None, host="10.0.0.1"):
        self.headers = {"x-forwarded-for": xff} if xff else {}
        self.client = type("C", (), {"host": host})()


def test_client_address_uses_the_proxy_appended_entry(monkeypatch):
    monkeypatch.delenv("SPAI_PROXY_HOPS", raising=False)
    # The caller wrote "1.2.3.4"; the host's proxy appended the real address.
    assert security.client_address(_Req("1.2.3.4, 203.0.113.9")) == "203.0.113.9"
    assert security.client_address(_Req("203.0.113.9")) == "203.0.113.9"


def test_client_address_with_two_proxies_and_with_none(monkeypatch):
    monkeypatch.setenv("SPAI_PROXY_HOPS", "2")
    assert security.client_address(_Req("6.6.6.6, 203.0.113.9, 10.1.1.1")) == "203.0.113.9"
    monkeypatch.setenv("SPAI_PROXY_HOPS", "0")
    assert security.client_address(_Req("6.6.6.6", host="198.51.100.7")) == "198.51.100.7"


def test_spoofed_forwarded_for_cannot_dodge_the_sign_in_limit(test_school):
    c = TestClient(app)
    codes = []
    for i in range(12):
        r = c.post("/instructor/login", json={"email": f"nobody{i}@x.edu", "password": "wrong-password"},
                   headers={"X-Forwarded-For": f"9.9.9.{i}, 203.0.113.50"})
        codes.append(r.status_code)
    assert 429 in codes


# ---- budgets --------------------------------------------------------------------

def test_ask_is_rate_limited_per_headset(client, monkeypatch):
    import app.routes.ask as ask_route
    monkeypatch.setattr(ask_route, "ask_spai", lambda *a, **k: "ok")
    body = {"question": "What next?", "station": next(iter(ask_route.STATION_SCRIPTS)), "step_index": 0}
    codes = [client.post("/ask", json=body).status_code for _ in range(security.ask_limiter.limit + 1)]
    assert codes[:-1] == [200] * security.ask_limiter.limit
    assert codes[-1] == 429


def test_offline_pin_on_upload_shares_the_pin_budget(test_school):
    learner = test_school.add_learner()
    for _ in range(security.pin_limiter.limit):
        assert security.pin_limiter.hit(_device_id(test_school))
    r = test_school.headset.put("/sessions/run-pin-00000001", json=_run(learner["id"], pin="0000"))
    assert r.status_code == 429


def _device_id(school) -> str:
    return store.get_store().device_for_token(school.token)["id"]


# ---- timestamps -----------------------------------------------------------------

def test_run_times_are_stored_in_one_utc_format(test_school):
    learner = test_school.add_learner()
    r = test_school.headset.put("/sessions/run-tz-000000001", json=_run(
        learner["id"], started_at="2026-11-12T05:00:00.250-05:00", ended_at="2026-11-12T10:20:00+00:00",
        events=[{"at": "2026-11-12T10:01:00Z", "kind": "step", "station": "decon", "message": "m"}]))
    assert r.status_code == 200, r.text
    saved = r.json()
    assert saved["started_at"] == "2026-11-12T10:00:00Z"
    assert saved["ended_at"] == "2026-11-12T10:20:00Z"


def test_unparseable_run_time_is_refused(test_school):
    learner = test_school.add_learner()
    r = test_school.headset.put("/sessions/run-bad-00000001", json=_run(learner["id"], ended_at="last tuesday"))
    assert r.status_code == 422


def test_retention_runs_from_the_scheduled_job(test_school, monkeypatch):
    learner = test_school.add_learner()
    test_school.headset.put("/sessions/run-old-00000001", json=_run(
        learner["id"], started_at="2020-01-01T10:00:00Z", ended_at="2020-01-01T10:20:00Z"))
    test_school.headset.put("/sessions/run-new-00000001", json=_run(
        learner["id"], started_at="2099-01-01T10:00:00Z", ended_at="2099-01-01T10:20:00Z"))
    monkeypatch.setenv("SPAI_RETENTION_DAYS", "365")
    assert apply_retention() == 1
    monkeypatch.setenv("SPAI_RETENTION_DAYS", "0")
    assert apply_retention() == 0


# ---- uploads --------------------------------------------------------------------

def test_oversized_upload_is_refused_without_reading_it_all(client, monkeypatch):
    monkeypatch.setattr(uploads, "MAX_FILE_SIZE_BYTES", 1000)
    r = client.post("/detect", files={"image": ("big.jpg", b"\xff" * 5000, "image/jpeg")})
    assert r.status_code == 413


def test_decompression_bomb_is_refused_before_decoding():
    buf = io.BytesIO()
    Image.new("1", (8000, 8000)).save(buf, format="PNG")  # 64 MP, a few KB on disk
    assert len(buf.getvalue()) < 100_000
    with pytest.raises(InvalidImageError):
        Detector()._real_detect(buf.getvalue())


# ---- headers and errors ---------------------------------------------------------

def test_every_response_carries_the_browser_protections(client):
    r = client.get("/health")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["cache-control"] == "no-store"
    assert "strict-transport-security" not in r.headers
    r = client.get("/health", headers={"X-Forwarded-Proto": "https"})
    assert r.headers["strict-transport-security"].startswith("max-age=")


def test_an_unexpected_error_answers_json():
    @app.get("/__boom_for_test")
    def boom():
        raise RuntimeError("kaboom")
    try:
        r = TestClient(app, raise_server_exceptions=False).get("/__boom_for_test")
    finally:
        app.router.routes = [rt for rt in app.router.routes if getattr(rt, "path", "") != "/__boom_for_test"]
    assert r.status_code == 500
    assert r.json()["detail"].startswith("Something went wrong")
    assert "kaboom" not in r.text
