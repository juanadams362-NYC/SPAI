// School A must never see or change anything belonging to school B.
// Ported from backend/tests/test_tenancy.py.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client, School, resetLimits, cleanRun, runId } from './helpers.mjs';

beforeEach(resetLimits);
const two = async () => [await School.create('School A'), await School.create('School B')];

test('rosters are separate', async () => {
  const [a, b] = await two();
  await a.addLearner('Only In A');
  await b.addLearner('Only In B');
  assert.deepEqual((await a.headset.get('/learners')).json.learners.map((l) => l.name), ['Only In A']);
  assert.deepEqual((await b.headset.get('/learners')).json.learners.map((l) => l.name), ['Only In B']);
  assert.deepEqual((await a.admin.get('/instructor/api/overview')).json.roster.map((r) => r.name), ['Only In A']);
});

test("headset cannot sign in or upload as another school's learner", async () => {
  const [a, b] = await two();
  const theirs = await b.addLearner();
  assert.equal((await a.headset.post(`/learners/${theirs.id}/verify-pin`, { pin: theirs.pin })).status, 404);
  assert.equal((await a.headset.put(`/sessions/${runId('cross')}`, cleanRun(theirs.id))).status, 404);
  assert.deepEqual((await b.admin.get(`/instructor/api/learners/${theirs.id}`)).json.sessions, []);
});

test('same run id in two schools does not collide', async () => {
  const [a, b] = await two();
  const la = await a.addLearner('A');
  const lb = await b.addLearner('B');
  const id = runId('same');
  await a.headset.put(`/sessions/${id}`, cleanRun(la.id));
  await b.headset.put(`/sessions/${id}`, cleanRun(lb.id));
  assert.equal((await a.session(id)).learner_name, 'A');
  assert.equal((await b.session(id)).learner_name, 'B');
});

test("instructor cannot read or change another school's records", async () => {
  const [a, b] = await two();
  const theirs = await b.addLearner();
  const id = runId('theirs');
  await b.headset.put(`/sessions/${id}`, cleanRun(theirs.id));
  const headsetB = (await b.admin.get('/instructor/api/headsets')).json.headsets[0].id;
  for (const [method, path] of [
    ['get', `/instructor/api/learners/${theirs.id}`],
    ['get', `/instructor/api/learners/${theirs.id}/export`],
    ['post', `/instructor/api/learners/${theirs.id}/reset-pin`],
    ['delete', `/instructor/api/learners/${theirs.id}`],
    ['get', `/instructor/api/sessions/${id}`],
    ['delete', `/instructor/api/sessions/${id}`],
    ['delete', `/instructor/api/headsets/${headsetB}`],
  ]) {
    assert.equal((await a.admin[method](path, method === 'post' ? {} : undefined)).status, 404, path);
  }
  assert.equal((await a.admin.patch(`/instructor/api/team/${b.adminUser.id}`, { disabled: true })).status, 404);
  assert.equal((await b.headset.get('/device/me')).status, 200);
  assert.ok(await b.session(id));
  assert.equal((await b.admin.get('/instructor/api/team')).json.instructors.length, 1);
});

test('CSV export and activity log are per school', async () => {
  const [a, b] = await two();
  const lb = await b.addLearner('Secret B Student');
  await b.headset.put(`/sessions/${runId('csv')}`, cleanRun(lb.id));
  assert.ok(!(await a.admin.get('/instructor/api/export.csv')).text.includes('Secret B Student'));
  assert.ok((await a.admin.get('/instructor/api/activity')).json.events.every((e) => !e.detail.includes('Secret B')));
});

test('protocols are per school', async () => {
  const [a, b] = await two();
  const p = (await a.admin.get('/instructor/api/protocol')).json;
  p.stations[0].steps[0].instruction = 'School A wording.';
  await a.admin.put('/instructor/api/protocol', p);
  assert.equal((await a.headset.get('/protocol')).json.stations[0].steps[0].instruction, 'School A wording.');
  assert.ok((await b.headset.get('/protocol')).json.is_standard);
});

test('pairing code joins the school that made it', async () => {
  const [a, b] = await two();
  const code = (await b.admin.post('/instructor/api/headsets/pairing-code', {})).json.code;
  assert.equal((await new Client().post('/device/pair', { code, name: 'New' })).json.organization.name, 'School B');
  assert.equal((await b.admin.get('/instructor/api/headsets')).json.headsets.length, 2);
  assert.equal((await a.admin.get('/instructor/api/headsets')).json.headsets.length, 1);
});

test('one email belongs to one school', async () => {
  const [a, b] = await two();
  assert.equal((await b.admin.post('/instructor/api/team/invite', { email: a.email })).status, 400);
});
