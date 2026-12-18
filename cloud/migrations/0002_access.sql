-- Each school's plan and how long its access lasts. Set by the SPAI operator
-- (npm run admin set-access), never by the school.
--   plan          a label for what the school bought, e.g. pilot, standard
--   access_until  last day of access, YYYY-MM-DD (UTC), inclusive. NULL = no end date
--   suspended     1 = access turned off now, whatever the date
--   max_learners, max_headsets  limits for the plan. NULL = no limit
ALTER TABLE orgs ADD COLUMN plan TEXT NOT NULL DEFAULT 'pilot';
ALTER TABLE orgs ADD COLUMN access_until TEXT;
ALTER TABLE orgs ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orgs ADD COLUMN max_learners INTEGER;
ALTER TABLE orgs ADD COLUMN max_headsets INTEGER;
