-- SPAI records, one database for every school on this server.
-- Same model as backend/app/store.py: everything belongs to one organization,
-- and every query filters on it. Secrets are stored hashed only.

CREATE TABLE IF NOT EXISTS orgs (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS instructors (
    id          TEXT PRIMARY KEY,
    org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name        TEXT NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('admin', 'instructor')),
    pw_hash     TEXT NOT NULL,
    disabled    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS logins (
    token_hash    TEXT PRIMARY KEY,
    instructor_id TEXT NOT NULL REFERENCES instructors(id) ON DELETE CASCADE,
    expires_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
    token_hash  TEXT PRIMARY KEY,
    org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    email       TEXT NOT NULL,
    role        TEXT NOT NULL,
    expires_at  INTEGER NOT NULL,
    used        INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS devices (
    id            TEXT PRIMARY KEY,
    org_id        TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    token_hash    TEXT NOT NULL UNIQUE,
    created_at    TEXT NOT NULL,
    last_seen_at  TEXT,
    revoked       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pairing_codes (
    code_hash   TEXT PRIMARY KEY,
    org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    expires_at  INTEGER NOT NULL,
    used        INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS learners (
    id            TEXT PRIMARY KEY,
    org_id        TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    cohort        TEXT NOT NULL DEFAULT '',
    is_demo       INTEGER NOT NULL DEFAULT 0,
    pin_hash      TEXT NOT NULL,
    failed_pins   INTEGER NOT NULL DEFAULT 0,
    locked_until  INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    org_id              TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    id                  TEXT NOT NULL,
    learner_id          TEXT REFERENCES learners(id) ON DELETE CASCADE,
    learner_name        TEXT NOT NULL,
    device_id           TEXT,
    identity            TEXT NOT NULL DEFAULT 'verified',
    role                TEXT NOT NULL DEFAULT 'Trainee',
    mode                TEXT NOT NULL DEFAULT 'assessed',
    headset             TEXT NOT NULL DEFAULT '',
    started_at          TEXT NOT NULL,
    ended_at            TEXT NOT NULL,
    duration_s          INTEGER NOT NULL DEFAULT 0,
    completed           INTEGER NOT NULL DEFAULT 0,
    stations_completed  INTEGER NOT NULL DEFAULT 0,
    contamination_count INTEGER NOT NULL DEFAULT 0,
    score               INTEGER NOT NULL DEFAULT 0,
    verdict             TEXT NOT NULL DEFAULT 'incomplete',
    detail              TEXT NOT NULL DEFAULT '{}',
    received_at         TEXT NOT NULL,
    PRIMARY KEY (org_id, id)
);
CREATE TABLE IF NOT EXISTS events (
    seq         INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id      TEXT NOT NULL,
    session_id  TEXT NOT NULL,
    at          TEXT NOT NULL,
    kind        TEXT NOT NULL,
    station     TEXT,
    message     TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (org_id, session_id) REFERENCES sessions(org_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS protocols (
    org_id      TEXT PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    body        TEXT NOT NULL,
    version     INTEGER NOT NULL,
    updated_at  TEXT NOT NULL,
    updated_by  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
    seq     INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id  TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    at      TEXT NOT NULL,
    actor   TEXT NOT NULL,
    action  TEXT NOT NULL,
    detail  TEXT NOT NULL DEFAULT ''
);

-- New on Cloudflare: a Worker keeps no memory between requests, so the
-- sign-in / pairing / PIN rate limits and each headset run's workflow state
-- live here instead of in the process.
CREATE TABLE IF NOT EXISTS rate_hits (
    key  TEXT NOT NULL,
    at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflows (
    key         TEXT PRIMARY KEY,       -- device id + run id
    body        TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_learners_org ON learners(org_id);
CREATE INDEX IF NOT EXISTS idx_sessions_learner ON sessions(org_id, learner_id, started_at);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(org_id, session_id, seq);
CREATE INDEX IF NOT EXISTS idx_devices_org ON devices(org_id);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit(org_id, seq);
CREATE INDEX IF NOT EXISTS idx_rate_hits ON rate_hits(key, at);
CREATE INDEX IF NOT EXISTS idx_workflows_age ON workflows(updated_at);
