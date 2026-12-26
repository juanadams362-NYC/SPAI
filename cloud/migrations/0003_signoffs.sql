-- A teacher's sign-off on a learner at one station: the human judgement on
-- top of the automatic skill level. One per learner per station; signing
-- again replaces it, removing it deletes the row.
CREATE TABLE IF NOT EXISTS signoffs (
    org_id        TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    learner_id    TEXT NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
    station       TEXT NOT NULL,
    instructor_id TEXT NOT NULL,
    instructor    TEXT NOT NULL,
    note          TEXT NOT NULL DEFAULT '',
    level_at_signoff TEXT NOT NULL,
    signed_at     TEXT NOT NULL,
    PRIMARY KEY (learner_id, station)
);
CREATE INDEX IF NOT EXISTS idx_signoffs_org ON signoffs(org_id);
