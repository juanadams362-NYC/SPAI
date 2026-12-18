// A demo school with a sample cohort, for demos and screenshots. Port of
// backend/app/seed_demo.py. Every learner it creates is flagged as demo data
// and labelled "Sample cohort": invented people and invented runs, never to
// be mistaken for a real class.
//
// Created one learner per request (the free plan limits database queries per
// request); `npm run admin demo` drives it.

import * as scoring from './scoring.js';
import * as protocol from './protocol.js';

export const COHORT = 'Sample cohort';
export const ORG_NAME = 'Demo School';
export const ADMIN_EMAIL = 'demo-admin@example.com';

// [name, starting skill 0..1, improvement per run, number of runs]
export const LEARNERS = [
  ['Avery Chen', 0.55, 0.12, 6], ['Jordan Okafor', 0.35, 0.10, 7], ['Priya Raman', 0.70, 0.08, 5],
  ['Marcus Bell', 0.25, 0.06, 6], ['Sofia Alvarez', 0.50, 0.14, 5], ['Dee Thompson', 0.40, 0.09, 4],
  ['Noah Fitzgerald', 0.60, 0.05, 3], ['Imani Brooks', 0.45, 0.13, 6], ['Tomas Novak', 0.30, 0.11, 2],
  ['Hana Kimura', 0.65, 0.10, 4], ['Riley Osei', 0.20, 0.07, 1], ['Sam Whitaker', 0.50, 0.00, 0],
];

const INSTRUMENTS = ['Adson Dressing Forceps', 'Babcock Tissue Forceps', 'Halsted Mosquito Forceps',
  'Mayo-Hegar Needle Holder', 'Operating Scissors', 'Scalpel Handle No. 3'];

// Small seeded PRNG so a demo looks the same each time it is created.
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    random: next,
    uniform: (lo, hi) => lo + (hi - lo) * next(),
    randint: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    sample(list, k) {
      const copy = [...list];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy.slice(0, k);
    },
  };
}

const iso = (ms) => new Date(Math.round(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, '+00:00');

// One invented run. Lower skill means more alerts and a higher chance of
// stopping early; the trouble spots mirror where real trainees slip.
function inventRun(r, skill, startedMs) {
  const events = [];
  let clock = startedMs;
  const slip = Math.max(0.03, 0.55 * (1 - skill));
  const log = (kind, station, message, seconds) => {
    clock += seconds * 1000;
    events.push({ at: iso(clock), kind, station, message });
  };

  let done = 0;
  for (const key of scoring.STATIONS) {
    const title = scoring.STATION_TITLES[key];
    log('station_start', key, `Started ${title}`, r.uniform(8, 30));
    if ((key === 'decontamination' || key === 'inspection') && r.random() < slip * (key === 'inspection' ? 1.3 : 0.8)) {
      log('contamination', key, 'Contamination detected — workflow halted', r.uniform(20, 70));
      log('acknowledge', key, 'Contamination acknowledged — workflow resumed', r.uniform(10, 40));
    }
    if (r.random() < slip * 0.5) log('redo', key, `Redo ${title}`, r.uniform(30, 80));
    if (key === 'tray_assembly' && r.random() < slip * 0.9) {
      log('count_mismatch', key, 'Count sheet did not match: Halsted Mosquito Forceps missing', r.uniform(40, 90));
    }
    if ((key === 'inspection' || key === 'tray_assembly') && r.random() < slip * 0.35) {
      log('send_back', key, `Failed ${title} — tray sent back to Decontamination`, r.uniform(30, 60));
    }
    if (r.random() < slip * 0.18) break; // ran out of time / gave up
    log('station_complete', key, `Completed ${title}`, r.uniform(90, 240) * (1.5 - skill * 0.6));
    done += 1;
  }

  return {
    id: 'demo-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16),
    role: 'Trainee', mode: 'assessed', headset: `Lab headset ${r.randint(1, 4)}`,
    started_at: iso(startedMs), ended_at: iso(clock),
    duration_s: Math.floor((clock - startedMs) / 1000),
    completed: done === scoring.STATIONS.length, stations_completed: done,
    events, instruments_seen: r.sample(INSTRUMENTS, r.randint(3, 6)),
    app_version: 'demo', detection_mode: 'On-Device',
  };
}

// Add sample learner number `index` with their invented runs.
export async function seedLearner(store, orgId, index) {
  const [name, skill, growth, runs] = LEARNERS[index];
  const r = rng(7 * 1000 + index);
  const rubric = (await protocol.forOrg(store, orgId)).rubric;
  const learner = await store.addLearner(orgId, name, COHORT, true);
  const nowMs = Date.now();
  for (let i = 0; i < runs; i++) {
    // Spread runs over the last six weeks, most recent last.
    const started = nowMs - (runs - i) * r.uniform(4, 7) * 86400_000 - r.uniform(0, 6) * 3600_000;
    const record = { ...inventRun(r, Math.min(0.97, skill + growth * i), started), learner_id: learner.id };
    await store.saveSession(orgId, null, record, rubric, 'verified', { learner, readBack: false });
  }
  return { name, pin: learner.pin, runs };
}

// One run, timed now, for a sample learner, so a dashboard demo can show a
// run arriving without a headset in the room. Sample learners only.
export async function liveRun(store, orgId, name, clean = true) {
  const learner = (await store.listLearners(orgId)).find((l) => l.is_demo && l.name.toLowerCase() === String(name).toLowerCase());
  if (!learner) return null;
  const record = { ...inventRun(rng(Date.now() % 100000), clean ? 0.97 : 0.35, Date.now() - 18 * 60_000), learner_id: learner.id };
  return store.saveSession(orgId, null, record, (await protocol.forOrg(store, orgId)).rubric);
}
