# SPAI Backend

FastAPI service that runs YOLO inference for the SPAI visionOS app.

## Status

- Two models, loaded once at startup and warmed up so the first frame is fast:
  - `model/best.pt` — PPE (glove / hand)
  - `model/instruments_best.pt` — six named surgical instruments
- If a weights file is missing, that detector runs in stub mode and returns
  fixed fake detections, so the app can be developed without the model.

## Endpoints

| Route | What it does |
| --- | --- |
| `GET /` | Service metadata |
| `GET /health`, `/health/stats`, `/health/dashboard` | Liveness, JSON stats, HTML status page |
| `GET /model/status` | PPE model state |
| `POST /detect` | Gloves and hands in one image |
| `POST /detect/batch` | Same, for up to 16 images |
| `POST /detect-tray` | Named instruments, tray loaded/empty, and the identified instrument |
| `POST /analyze` | **Everything for one frame in one upload**: PPE, named instruments (each flagged `held` or not), tray state, and the identified instrument |
| `GET /instruments`, `/instruments/{key}` | Reference card per instrument: what it is, how to recognise it, what to inspect |
| `GET/PATCH /settings` | Confidence thresholds, including `identify_threshold` |
| `POST /compliance/event`, `/compliance/reset`, `GET /compliance/state` | Workflow state machine |
| `POST /ask` | Ask SPAI — grounded in the station script and, when an instrument is named, its reference card |

Interactive docs at `/docs`.

### Instrument identification

`/analyze` and `/detect-tray` return an `identified` object for the one
instrument the user is most likely showing:

- an instrument with a hand or glove on it beats one lying on the bench;
- below `identify_threshold` (default 0.60) it is reported as a generic
  "Instrument" with `certain: false` rather than a name SPAI isn't sure of.

The names come from the label list inside the weights file. The knowledge
base is `app/instruments.py`; the app carries a matching copy in
`SPAI/InstrumentCatalog.swift` for on-device fallback — change both together.

## The pilot platform

One server holds any number of schools ("organizations"), each completely
separate. See [docs/how-spai-connects.md](../docs/how-spai-connects.md) for
the whole picture.

| Who | Proves who they are with | Can reach |
| --- | --- | --- |
| Headset | Its own token, from a one-time pairing code (`Authorization: Bearer`) | Its school's roster, PIN checks, protocol, run upload, detection, Ask SPAI |
| Instructor | Email and password; HttpOnly, SameSite=Strict session cookie | Their school's dashboard |
| Admin | Same, with the admin role | Also headsets, team, protocol edits, deletions, activity log |
| Operator | `X-SPAI-Operator` = `SPAI_OPERATOR_KEY` | Server-wide detection settings |

### Run it for real

    pip install -r requirements.txt
    export SPAI_DB=/persistent/spai.db          # must survive restarts
    export SPAI_OPERATOR_KEY=<long random>       # optional
    export SPAI_RETENTION_DAYS=730               # optional
    export GEMINI_API_KEY=<key>                  # for Ask SPAI
    export SPAI_PROXY_HOPS=1                     # proxies in front that append X-Forwarded-For (0 = none)
    uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers

Serve it over HTTPS (any host's TLS, or a proxy in front). Then onboard a
school:

    python -m app.admin create-org --name "Riverside College" \
        --admin-email director@riverside.edu --url https://app.example.com

Back up daily:

    python -m app.admin backup /backups/spai-$(date +%F).db

### A demo school

    python -m app.seed_demo

Creates "Demo School" with a flagged sample cohort, a demo admin sign-in
and a headset pairing code, all printed. Not for real data.

## Tests

    cd backend
    pytest -q

GitHub Actions runs the same suite on every push that touches `backend/`
(`.github/workflows/backend-tests.yml`).

## Limits that keep one bad request from hurting a class

| Limit | Value | Where |
| --- | --- | --- |
| Sign-in attempts | 8 per 5 min, per email and per address | `security.py` |
| Pairing-code tries | 10 per 5 min, per address | `security.py` |
| PIN checks (sign-in and offline-run uploads together) | 20 per 5 min per headset, plus a 10-minute lock after 5 wrong | `security.py`, `store.py` |
| Ask SPAI questions | 30 per 5 min per headset | `security.py` |
| Image upload | 10 MB, 40 megapixels | `routes/uploads.py`, `inference/detector.py` |
| Frames being checked at once | 8; the rest wait up to 10 s, then get 503 and the headset checks on device | `routes/uploads.py` |

Addresses come from the entry the host's proxy appends to `X-Forwarded-For`
(`SPAI_PROXY_HOPS`, default 1), never from the entry a caller can write.
Retention (`SPAI_RETENTION_DAYS`) is applied at startup and then daily.

## Run locally

    cd backend
    pip install -r requirements.txt
    uvicorn app.main:app --reload --port 8000

## Architecture

The detector is loaded once at server startup and reused across requests.
Routes never touch the model directly. They call Detector.detect(), which
picks stub or real mode based on whether best.pt exists on disk.

In stub mode, /detect returns fixed fake detections so the visionOS
frontend can develop against a working API contract before v2 trains.

In real mode, /detect runs YOLO. The JSON shape stays identical.
