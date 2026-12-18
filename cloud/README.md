# SPAI server on Cloudflare (free plan)

Live: https://spai-server.juanadams347.workers.dev, with the instructor dashboard at `/instructor`.

This is the Python server in `backend/` rebuilt as a Cloudflare Worker with a D1 database. It keeps the same routes and answers, so headsets and the dashboard work unchanged. What's different:

- **No detection models on the server.** `/analyze`, `/detect` and `/detect-tray` answer 503, and the headset uses its on-device models (its default). "Keep camera frames on this headset" can stay on.
- **State lives in D1.** Rate limits, PIN lockouts and per-headset workflow state are stored there, because a Worker keeps no memory between requests.
- **Hashing fits the free plan's CPU limit.** Passwords use PBKDF2-SHA256 at 100,000 rounds. PINs use HMAC with the `PIN_PEPPER` secret.
- **Admin tasks are `npm run admin`** instead of `python -m app.admin`.
- **Daily cron** at 03:17 UTC applies retention and clears expired sign-ins, codes and rate-limit rows.

## Secrets

These are set with `wrangler secret put NAME`. A copy is in `.secrets.local.json`, which is git-ignored and must never be committed.

| Secret | What it's for |
|---|---|
| `OPERATOR_KEY` | Unlocks `npm run admin`. |
| `PIN_PEPPER` | Mixed into every PIN hash. **Never change or lose it**, or every learner's PIN stops working. Keep a copy somewhere safe. |
| `GEMINI_API_KEY` | For Ask SPAI. Optional; everything else works without it. Set it yourself with `wrangler secret put GEMINI_API_KEY`. |

## Run the server

```bash
export SPAI_SERVER=https://spai-server.juanadams347.workers.dev
export SPAI_OPERATOR_KEY="$(node -p "require('./.secrets.local.json').OPERATOR_KEY")"

npm run admin doctor                       # is it ready for a class?
npm run admin create-org -- --name "Riverside College" --admin-email director@riverside.edu
npm run admin invite-admin -- --org <id> --email someone@riverside.edu
npm run admin list-orgs
npm run admin demo                         # Demo School with a sample cohort
npm run admin live-run -- "Avery Chen"     # a sample run arriving now, for a live demo
npm run admin backup                       # download a copy of the database
npm run admin set-access -- --org <id> --until 2027-08-31 --plan standard --learners 60 --headsets 4
npm run admin pause -- --org <id>          # didn't renew: turn access off now, nothing is deleted
npm run admin resume -- --org <id>         # turn it back on
```

D1 also keeps 7 days of point-in-time history (`wrangler d1 time-travel --help`).

## Develop

```bash
npm run db:local     # create the local database
npm run dev          # http://127.0.0.1:8787, uses .dev.vars
npm test             # 69 tests, run against the dev server
npm run deploy       # apply migrations, then deploy
```

## Free-plan limits (Workers + D1)

- **Requests:** 100,000 a day.
- **CPU:** about 10 ms per request.
- **D1:** 5 GB of storage, 5 million rows read and 100,000 rows written per day.

A pilot class uses a tiny fraction of this.
