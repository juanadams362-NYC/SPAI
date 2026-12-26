// Pure-logic tests: scoring, instruments, protocol validation, the workflow
// engine and the Ask SPAI prompt. Ported from backend/tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as scoring from '../src/scoring.js';
import * as instruments from '../src/instruments.js';
import * as protocol from '../src/protocol.js';
import * as compliance from '../src/compliance.js';
import { readFileSync } from 'node:fs';
import { buildContext, cleanHistory, SYSTEM_PROMPT } from '../src/ask.js';
import { cleanRun, ev } from './helpers.mjs';

test('clean run is competent with full marks', () => {
  const r = scoring.scoreSession(cleanRun('x'));
  assert.deepEqual([r.score, r.verdict], [100, 'competent']);
  assert.deepEqual(r.coaching, ['Clean run. Every station completed with no alerts.']);
});

test('one contamination fails competency even at a passing score', () => {
  const run = cleanRun('x');
  run.events.splice(3, 0, ev('contamination', 'inspection'));
  const r = scoring.scoreSession(run);
  assert.deepEqual([r.score, r.verdict], [80, 'needs_practice']);
});

test('deductions add up and never go below zero', () => {
  const run = cleanRun('x');
  run.events.push(ev('send_back', 'tray_assembly'), ev('redo', 'packaging'), ev('count_mismatch', 'tray_assembly'));
  assert.equal(scoring.scoreSession(run).score, 75);
  for (let i = 0; i < 9; i++) run.events.push(ev('contamination', 'decontamination'));
  assert.equal(scoring.scoreSession(run).score, 0);
});

test('unfinished run is incomplete whatever the score', () => {
  const r = scoring.scoreSession({ completed: false, stations_completed: 2, events: [] });
  assert.equal(r.verdict, 'incomplete');
  assert.match(r.coaching.at(-1), /Stopped at Tray Assembly/);
});

test('every model label has a reference card, lookup tolerates spelling', () => {
  for (const label of ['Adson Dressing Forceps', 'Babcock Tissue Forceps', 'Halsted Mosquito Forceps',
    'Mayo-Hegar Needle Holder', 'Operating Scissors', 'Scalpel Handle No. 3']) {
    assert.ok(instruments.lookup(label), label);
  }
  assert.equal(instruments.lookup('needle holder').key, 'mayo_hegar_needle_holder');
  assert.equal(instruments.lookup('  SCISSORS ').key, 'operating_scissors');
  assert.equal(instruments.lookup('banana'), null);
});

test('ask prompt includes the reference for a named instrument, and none otherwise', () => {
  const withRef = buildContext('inspection', 1, 'gloves detected, holding Mayo-Hegar Needle Holder', 'what is this?');
  assert.match(withRef, /Instrument reference:\n- Mayo-Hegar Needle Holder/);
  assert.match(withRef, />> Look over each instrument/);
  const without = buildContext('inspection', 99, 'gloves detected', 'what next?');
  assert.doesNotMatch(without, /Instrument reference/);
  assert.match(without, /Current step: 4 of 4/);
});

test('standard protocol validates; broken ones are refused with a reason', () => {
  const std = protocol.standardProtocol();
  assert.equal(protocol.validate(std).stations.length, 5);
  const missing = structuredClone(std);
  missing.stations.pop();
  assert.throws(() => protocol.validate(missing), /Seal Validation station is missing/);
  const badCheck = structuredClone(std);
  badCheck.stations[0].steps[0].condition = 'telepathy';
  assert.throws(() => protocol.validate(badCheck), /unknown check 'telepathy'/);
  const badCount = structuredClone(std);
  badCount.count_sheets[0].items[0].count = 50;
  assert.throws(() => protocol.validate(badCount), /count from 0 to 20/);
});

test('workflow: clean in-order run reaches complete', () => {
  const w = compliance.freshState();
  for (const step of compliance.STEPS) {
    assert.ok(compliance.processEvent(w, 'start_step', step).accepted);
    assert.ok(compliance.processEvent(w, 'complete_step', step).accepted);
  }
  assert.equal(w.state, 'complete');
  assert.equal(w.event_count, 10);
});

test('workflow: out-of-order start is refused', () => {
  const w = compliance.freshState();
  const r = compliance.processEvent(w, 'start_step', 'packaging');
  assert.equal(r.accepted, false);
  assert.match(r.message, /Expected decontamination/);
  assert.ok(compliance.processEvent(w, 'start_step', 'decontamination').accepted);
});

test('workflow: contamination halts until acknowledged', () => {
  const w = compliance.freshState();
  compliance.processEvent(w, 'start_step', 'decontamination');
  assert.ok(compliance.processEvent(w, 'contamination').accepted);
  assert.equal(compliance.processEvent(w, 'complete_step', 'decontamination').accepted, false);
  assert.ok(compliance.processEvent(w, 'acknowledge').accepted);
  assert.ok(compliance.processEvent(w, 'complete_step', 'decontamination').accepted);
  assert.equal(w.state, 'in_progress');
  assert.equal(w.current_step, null);
});

// ---- skills ---------------------------------------------------------------------------

const runWith = (station, fields, identity = 'verified') => ({
  identity,
  result: { stations: scoring.STATIONS.map((key) => ({
    station: key, completed: false, clean: false, contamination: 0, send_back: 0, redo: 0, count_mismatch: 0,
    ...(key === station ? fields : {}),
  })) },
});
const clean = { completed: true, clean: true };
const messy = { completed: true, clean: false, redo: 1 };
const skillAt = (runs, station) => scoring.stationSkills(runs).find((k) => k.station === station);

test('two clean tries in a row is mastered', () => {
  assert.equal(skillAt([runWith('inspection', messy), runWith('inspection', clean), runWith('inspection', clean)], 'inspection').level, 'mastered');
});

test('a slip after a clean run drops back to developing', () => {
  assert.equal(skillAt([runWith('inspection', clean), runWith('inspection', clean), runWith('inspection', messy)], 'inspection').level, 'developing');
});

test('three messy tries needs work; never tried is not yet', () => {
  const runs = [runWith('packaging', messy), runWith('packaging', messy), runWith('packaging', messy)];
  assert.equal(skillAt(runs, 'packaging').level, 'needs_work');
  assert.equal(skillAt(runs, 'seal_validation').level, 'not_yet');
  assert.equal(skillAt(runs, 'packaging').attempts, 3);
});

test('runs with an unconfirmed PIN do not count toward skills', () => {
  const runs = [runWith('inspection', clean, 'unconfirmed'), runWith('inspection', clean, 'unconfirmed')];
  assert.equal(skillAt(runs, 'inspection').level, 'not_yet');
});

test('steps confirmed by hand are counted per station, without costing points', () => {
  const run = cleanRun('x');
  run.events.splice(3, 0, ev('manual_override', 'inspection'));
  const r = scoring.scoreSession(run);
  assert.equal(r.score, 100);
  assert.equal(r.stations.find((s) => s.station === 'inspection').overrides, 1);
});

test('conversation history starts with the user, alternates, ends with SPAI, and is capped', () => {
  const turns = cleanHistory([
    { role: 'spai', text: 'Hi, ask me anything.' },
    { role: 'user', text: 'what is this?' },
    { role: 'user', text: 'the shiny one' },
    { role: 'spai', text: "That's a needle holder." },
    { role: 'user', text: '  ' },
    { role: 'user', text: 'the question being asked now' },
  ]);
  assert.deepEqual(turns.map((t) => t.role), ['user', 'assistant']);
  assert.equal(turns[0].text, 'what is this?\nthe shiny one');
  const many = cleanHistory(Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'spai' : 'user', text: 'x'.repeat(5000) })));
  assert.ok(many.length <= 10 && many.every((t) => t.text.length <= 1000));
  assert.deepEqual(cleanHistory('nonsense'), []);
});

test('step_started asks for an intro instead of a question; unknown triggers are refused', () => {
  const p = buildContext('inspection', 2, 'gloves detected', '', null, 'step_started');
  assert.match(p, /Task: The student just started this step\./);
  assert.doesNotMatch(p, /User question/);
  assert.match(p, />> Test the moving parts/);
  assert.throws(() => buildContext('inspection', 0, '', 'hi', null, 'sing'));
  assert.throws(() => buildContext('inspection', 0, '', 'hi', null, 'toString'));
});

test('the system prompt matches the Python server word for word', () => {
  const py = readFileSync(new URL('../../backend/app/ask_spai.py', import.meta.url), 'utf8');
  const m = py.match(/SYSTEM_PROMPT = """([\s\S]*?)"""/);
  assert.ok(m);
  assert.equal(SYSTEM_PROMPT, m[1]);
});
