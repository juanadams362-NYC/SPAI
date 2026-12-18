// The protections added in the hardening pass. Run against `npm run dev`.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, Client, School, resetLimits, cleanRun, runId } from './helpers.mjs';

beforeEach(resetLimits);

test('a malformed cookie is ignored, not a 500', async () => {
  const r = await new Client({ cookie: 'other=%E0%A4%A; spai_session=%E0%A4%A' }).get('/instructor/status');
  assert.equal(r.status, 200);
  assert.equal(r.json.signed_in, false);
});

test('ask: built-in object names are not stations', async () => {
  const s = await School.create();
  for (const station of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const r = await s.headset.post('/ask', { question: 'Hi', station, step_index: 0 });
    assert.equal(r.status, 400, station);
  }
});

test('ask is budgeted per headset', async () => {
  const s = await School.create();
  const codes = [];
  for (let i = 0; i < 61; i++) codes.push((await s.headset.post('/ask', { question: 'Hi', station: 'inspection', step_index: 0 })).status);
  assert.ok(codes.slice(0, 60).every((c) => c !== 429));
  assert.equal(codes[60], 429);
});

test('instrument lookups ignore built-in object names', async () => {
  const s = await School.create();
  assert.equal((await s.headset.get('/instruments/constructor')).status, 404);
});

test('run times are stored in one UTC format, and nonsense is refused', async () => {
  const s = await School.create();
  const learner = await s.addLearner();
  const r = await s.headset.put(`/sessions/${runId('run')}`, cleanRun(learner.id, {
    started_at: '2026-11-12T05:00:00.250-05:00', ended_at: '2026-11-12T10:20:00+00:00' }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.started_at, '2026-11-12T10:00:00Z');
  assert.equal(r.json.ended_at, '2026-11-12T10:20:00Z');
  const bad = await s.headset.put(`/sessions/${runId('run')}`, cleanRun(learner.id, { ended_at: 'last tuesday' }));
  assert.equal(bad.status, 422);
});

test('an oversized body is refused', async () => {
  const s = await School.create();
  const res = await fetch(`${BASE}/sessions/${runId('run')}`, {
    method: 'PUT', headers: { authorization: s.headset.headers.authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ pad: 'x'.repeat(1_100_000) }),
  });
  assert.equal(res.status, 413);
});

test('every response carries the browser protections', async () => {
  const r = await new Client().get('/health');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('cache-control'), 'no-store');
});
