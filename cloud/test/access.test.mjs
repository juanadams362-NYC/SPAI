// A school's plan and access: Juan sets them, the school can't, and when
// access ends nothing is lost. Plus the gradebook export and skills.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { School, operator, resetLimits, cleanRun, ev, runId } from './helpers.mjs';

beforeEach(resetLimits);

const setAccess = (s, body) => operator.patch(`/operator/orgs/${s.org.id}/access`, body);
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test('a new school is a pilot with no end date', async () => {
  const s = await School.create();
  const a = (await s.admin.get('/instructor/status')).json.access;
  assert.equal(a.active, true);
  assert.equal(a.plan, 'pilot');
  assert.equal(a.access_until, null);
});

test('only the operator can change access', async () => {
  const s = await School.create();
  assert.equal((await s.admin.patch(`/operator/orgs/${s.org.id}/access`, { access_until: '2099-01-01' })).status, 403);
  assert.equal((await setAccess(s, { access_until: '2027-02-30' })).status, 422);
  assert.equal((await setAccess(s, { max_learners: -1 })).status, 422);
  const r = await setAccess(s, { plan: 'standard', access_until: inDays(10) });
  assert.equal(r.status, 200);
  assert.equal(r.json.access.plan, 'standard');
  assert.equal(r.json.access.days_left, 11);
});

test('when access ends, headsets stop and the dashboard is export-only, with nothing deleted', async () => {
  const s = await School.create();
  const learner = await s.addLearner('Avery Chen');
  const id = runId('kept');
  assert.equal((await s.headset.put(`/sessions/${id}`, cleanRun(learner.id))).status, 200);

  await setAccess(s, { access_until: yesterday() });

  // Headset: 402, so the app can say "access ended" and keep runs to send later.
  for (const p of ['/device/me', '/learners', '/protocol']) assert.equal((await s.headset.get(p)).status, 402, p);
  assert.equal((await s.headset.put(`/sessions/${runId('late')}`, cleanRun(learner.id))).status, 402);

  // Dashboard: told why, can still export, can't add.
  const status = (await s.admin.get('/instructor/status')).json;
  assert.equal(status.access.active, false);
  assert.match(status.access.message, /ended on/);
  assert.equal((await s.admin.get('/instructor/api/overview')).status, 402);
  assert.equal((await s.admin.post('/instructor/api/learners', { names: ['New'] })).status, 402);
  assert.equal((await s.admin.post('/instructor/api/headsets/pairing-code', {})).status, 402);
  const csv = await s.admin.get('/instructor/api/export.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.text, new RegExp(id));
  assert.equal((await s.admin.get('/instructor/api/gradebook.csv')).status, 200);

  // Renewed: everything back, the old run still there.
  await setAccess(s, { access_until: inDays(365) });
  assert.equal((await s.headset.get('/learners')).status, 200);
  assert.ok(await s.session(id));
});

test('pausing a school works whatever the date, and resuming restores it', async () => {
  const s = await School.create();
  await setAccess(s, { suspended: true });
  assert.equal((await s.headset.get('/learners')).status, 402);
  assert.match((await s.admin.get('/instructor/status')).json.access.message, /paused/);
  await setAccess(s, { suspended: false });
  assert.equal((await s.headset.get('/learners')).status, 200);
});

test('plan limits on students and headsets', async () => {
  const s = await School.create();
  await setAccess(s, { max_learners: 2, max_headsets: 1 });
  assert.equal((await s.admin.post('/instructor/api/learners', { names: ['A', 'B'] })).status, 200);
  const over = await s.admin.post('/instructor/api/learners', { names: ['C'] });
  assert.equal(over.status, 403);
  assert.match(over.json.detail, /covers 2 students/);
  // One headset is already paired by School.create().
  assert.equal((await s.admin.post('/instructor/api/headsets/pairing-code', {})).status, 403);
  await setAccess(s, { max_learners: null, max_headsets: null });
  assert.equal((await s.admin.post('/instructor/api/learners', { names: ['C'] })).status, 200);
});

test('a lapsed school can still delete its own records', async () => {
  const s = await School.create();
  const learner = await s.addLearner('Jordan Okafor');
  await setAccess(s, { suspended: true });
  assert.equal((await s.admin.delete(`/instructor/api/learners/${learner.id}`)).status, 200);
});

test('skills, the setup checklist and the gradebook', async () => {
  const s = await School.create();
  const learner = await s.addLearner('Sam Rivera');
  const messy = cleanRun(learner.id);
  messy.events.push(ev('redo', 'inspection'));
  await s.headset.put(`/sessions/${runId('a')}`, { ...messy, started_at: '2026-11-10T10:00:00+00:00' });
  await s.headset.put(`/sessions/${runId('b')}`, { ...cleanRun(learner.id), started_at: '2026-11-11T10:00:00+00:00' });
  await s.headset.put(`/sessions/${runId('c')}`, { ...cleanRun(learner.id), started_at: '2026-11-12T10:00:00+00:00' });

  const o = (await s.admin.get('/instructor/api/overview')).json;
  const row = o.roster.find((r) => r.id === learner.id);
  assert.deepEqual(row.skills.map((k) => k.level), ['mastered', 'mastered', 'mastered', 'mastered', 'mastered']);
  assert.equal(row.first_score, 95);
  assert.equal(row.latest_score, 100);
  assert.deepEqual(o.setup, { team: 1, learners: 1, headsets: 1, protocol_customized: false, first_run: true });

  const detail = (await s.admin.get(`/instructor/api/learners/${learner.id}`)).json;
  assert.equal(detail.skills.find((k) => k.station === 'inspection').attempts, 3);

  const csv = (await s.admin.get('/instructor/api/gradebook.csv')).text.trim().split('\r\n');
  assert.match(csv[0], /^learner,cohort,competent,assessed_runs/);
  assert.match(csv[1], /^Sam Rivera,Fall A,yes,3,3,95,100,100,98,5,0,Mastered/);
});

test('a teacher signs a station off, it shows everywhere, and can be taken back', async () => {
  const s = await School.create();
  const learner = await s.addLearner('Lee Park');
  const base = `/instructor/api/learners/${learner.id}/signoffs`;
  assert.equal((await s.admin.put(`${base}/kitchen`, {})).status, 404);
  const r = await s.admin.put(`${base}/inspection`, { note: 'Seen on the bench' });
  assert.equal(r.status, 200);
  assert.equal(r.json.level_at_signoff, 'not_yet');

  const detail = (await s.admin.get(`/instructor/api/learners/${learner.id}`)).json;
  const so = detail.skills.find((k) => k.station === 'inspection').signoff;
  assert.equal(so.note, 'Seen on the bench');
  assert.match(so.by, /^Admin /);
  const row = (await s.admin.get('/instructor/api/overview')).json.roster.find((x) => x.id === learner.id);
  assert.equal(row.signed_off, 1);
  assert.match((await s.admin.get('/instructor/api/gradebook.csv')).text, /Lee Park,Fall A,no,0,0,,,,,0,1,/);
  assert.equal((await s.admin.get(`/instructor/api/learners/${learner.id}/export`)).json.signoffs[0].station, 'inspection');

  assert.equal((await s.admin.delete(`${base}/inspection`)).json.removed, true);
  assert.equal((await s.admin.get('/instructor/api/overview')).json.roster.find((x) => x.id === learner.id).signed_off, 0);
  // Deleting the learner takes their sign-offs too.
  await s.admin.put(`${base}/packaging`, {});
  assert.equal((await s.admin.delete(`/instructor/api/learners/${learner.id}`)).status, 200);
});
