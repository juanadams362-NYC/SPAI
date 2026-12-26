// SPAI server on Cloudflare Workers + D1.
//
// Same routes, request shapes and answers as the Python server in backend/,
// so headsets and the instructor dashboard work unchanged. Differences:
//   - No YOLO models on the server. /analyze, /detect and /detect-tray answer
//     503, and the headset uses its on-device models (its default anyway).
//   - Rate limits and per-headset workflow state live in D1, not in memory.
//   - Admin tasks (create a school, demo data, checks) are /operator/* routes
//     behind OPERATOR_KEY, driven by `npm run admin`.
//
// Callers: a paired headset (Authorization: Bearer <token>), a signed-in
// instructor (HttpOnly cookie), or the operator (X-SPAI-Operator). There is
// no "open" mode: every route that touches a school's data checks one.

import { Store, StoreError, LOGIN_TTL, signoffView } from './db.js';
import * as sec from './security.js';
import * as protocol from './protocol.js';
import * as instruments from './instruments.js';
import * as compliance from './compliance.js';
import * as scoring from './scoring.js';
import * as access from './access.js';
import * as demo from './demo.js';
import { STATION_SCRIPTS, SYSTEM_PROMPT, TRIGGERS, buildContext, cleanHistory, askLLM, LLMError } from './ask.js';
import DASHBOARD from './instructor.html';

const VERSION = '0.5.0-cloudflare';
const COOKIE = 'spai_session';

// ---- HTTP helpers -------------------------------------------------------------

class HttpError extends Error {
  constructor(status, detail) { super(detail); this.status = status; }
}
const fail = (status, detail) => { throw new HttpError(status, detail); };

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
}

// The largest legitimate body is a run upload: 2,000 events of ~400 bytes.
const MAX_BODY_BYTES = 1_000_000;

async function readJson(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) fail(413, 'That request is too large.');
  let text;
  try {
    text = await request.text();
  } catch {
    fail(400, "The request body couldn't be read.");
  }
  if (text.length > MAX_BODY_BYTES) fail(413, 'That request is too large.');
  try {
    return JSON.parse(text);
  } catch {
    fail(422, 'The request body must be JSON.');
  }
}

// One timestamp format for every stored run, the one the headset sends:
// 2026-12-18T06:02:40Z. Retention and run order compare these as text, so a
// run stamped with another offset or with milliseconds would sort wrongly.
function utcStamp(value, field) {
  const t = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(t)) {
    fail(422, `${field} must be an ISO-8601 date and time, like 2026-12-18T06:02:40Z.`);
  }
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// Minimal field checks with pydantic's behaviour: 422 and a reason.
const V = {
  obj(v) { if (!v || typeof v !== 'object' || Array.isArray(v)) fail(422, 'The request body must be a JSON object.'); return v; },
  str(o, f, { min = 0, max = 10_000, required = true, def = undefined, pattern = null } = {}) {
    let v = o[f];
    if (v === undefined || v === null) {
      if (!required) return def;
      fail(422, `${f} is required.`);
    }
    if (typeof v !== 'string') fail(422, `${f} must be text.`);
    if (v.length < min) fail(422, `${f} is too short.`);
    if (v.length > max) fail(422, `${f} is too long (max ${max}).`);
    if (pattern && !pattern.test(v)) fail(422, `${f} isn't in the expected format.`);
    return v;
  },
  int(o, f, { min = -Infinity, max = Infinity, def = 0 } = {}) {
    const v = o[f];
    if (v === undefined || v === null) return def;
    if (typeof v !== 'number' || !Number.isInteger(v)) fail(422, `${f} must be a whole number.`);
    if (v < min || v > max) fail(422, `${f} must be between ${min} and ${max}.`);
    return v;
  },
  bool(o, f, def = false) {
    const v = o[f];
    if (v === undefined || v === null) return def;
    if (typeof v !== 'boolean') fail(422, `${f} must be true or false.`);
    return v;
  },
  list(o, f, max) {
    const v = o[f];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) fail(422, `${f} must be a list.`);
    if (v.length > max) fail(422, `${f} has more than ${max} items.`);
    return v;
  },
};

// A malformed cookie (another site on the same domain, a browser extension)
// must not turn every dashboard request into a 500.
const safeDecode = (v) => { try { return decodeURIComponent(v); } catch { return ''; } };
const cookies = (request) => Object.fromEntries((request.headers.get('cookie') || '').split(';')
  .map((c) => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, safeDecode(v.join('='))]));

function loginCookie(request, token) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${LOGIN_TTL}${secure}`;
}
const clearCookie = `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

const clientAddress = (request) => request.headers.get('cf-connecting-ip') || 'unknown';

// ---- who is calling -------------------------------------------------------------

// 402 = the school's access ended or was paused. Headsets show that instead
// of "offline", keep their finished runs, and send them once access is back.
async function requireActiveSchool(ctx, orgId) {
  const a = access.accessOf(await ctx.store.getOrg(orgId));
  if (!a.active) fail(402, access.endedMessage(a));
  return a;
}

async function currentDevice(ctx, { allowEnded = false } = {}) {
  const auth = ctx.request.headers.get('authorization') || '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const device = await ctx.store.deviceForToken(token);
  if (!device) fail(401, "This headset isn't connected to a school, or was disconnected. Pair it again from Settings.");
  if (!allowEnded) await requireActiveSchool(ctx, device.org_id);
  return device;
}

// allowEnded: what a school can still do after its access ends. Sign in,
// export its records and delete them. Its data is its own.
async function currentInstructor(ctx, { allowEnded = false } = {}) {
  const who = await ctx.store.instructorForLogin(cookies(ctx.request)[COOKIE]);
  if (!who) fail(401, 'Sign in to the instructor dashboard first.');
  if (!allowEnded) await requireActiveSchool(ctx, who.org_id);
  // Requests that change something must come from this site's own pages.
  // The cookie is SameSite=Strict as well; this is the second lock.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(ctx.request.method)) {
    const origin = ctx.request.headers.get('origin');
    if (origin && origin.replace(/\/$/, '') !== ctx.url.origin) fail(403, "That request didn't come from the SPAI dashboard.");
  }
  return who;
}

async function requireAdmin(ctx, opts = {}) {
  const who = await currentInstructor(ctx, opts);
  if (who.role !== 'admin') fail(403, "Only an admin can do that. Ask your program's SPAI admin.");
  return who;
}

function requireOperator(ctx) {
  const expected = ctx.env.OPERATOR_KEY;
  const given = ctx.request.headers.get('x-spai-operator');
  if (!expected || !given || !sec.safeEqual(given, expected)) fail(403, 'Only the server operator can change this.');
}

const audit = (ctx, who, action, detail = '') => ctx.store.audit(who.org_id, who.email, action, detail);

// ---- routes: public -------------------------------------------------------------

const SETTINGS = {
  confidence_threshold: 0.25,
  instrument_confidence_threshold: 0.25,
  identify_threshold: instruments.DEFAULT_IDENTIFY_THRESHOLD ?? 0.6,
  model_path: 'on-headset',
  mode: 'on-device',
};

function privacy(env) {
  const retention = env.RETENTION_DAYS;
  return {
    camera_frames: 'Never stored. Frames stay on the headset: this server does not receive or check camera frames.',
    stored: [
      'Instructor names, work emails and hashed passwords',
      'Learner names and cohort labels entered by an instructor, and a hashed 4-digit PIN for each',
      'For each assessed run: start and end time, the steps and alerts that occurred, instruments recognised, ' +
        'and the score. Practice runs never leave the headset.',
      'A log of instructor actions such as adding learners, deleting records and editing the protocol',
    ],
    not_collected: ['Video or photos', 'Audio', 'Faces or other biometric identifiers', 'Patient information'],
    third_parties: "Ask SPAI sends the student's question, the current station's steps and a short text summary of " +
      'what the camera sees to Google Gemini to write an answer. No images, names or PINs are sent. ' +
      'This server runs on Cloudflare, which stores the records above.',
    separation: "Each school's records are kept separate. Instructors and headsets only ever see their own school's data.",
    retention: retention ? `Runs are deleted ${retention} days after they end.` : 'Runs are kept until an instructor deletes them.',
    erasure: 'Deleting a learner in the dashboard permanently removes that learner and all of their runs.',
    export: "An instructor can download every run as CSV, or one learner's full record as JSON.",
  };
}

const routes = [];
const route = (method, path, handler) => {
  const keys = [];
  const pattern = new RegExp('^' + path.replace(/:([a-z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, pattern, keys, handler });
};

// A person opening the bare address in a browser wants the dashboard; apps get the JSON.
route('GET', '/', (ctx) => ((ctx.request.headers.get('accept') || '').includes('text/html')
  ? Response.redirect(`${ctx.url.origin}/instructor`, 302)
  : json({ name: 'SPAI Backend', version: VERSION, docs: '/docs', instructor: '/instructor' })));
route('GET', '/health', () => json({ status: 'ok' }));
route('GET', '/health/stats', () => json({ status: 'ok', version: VERSION, detection: 'on-headset' }));
route('GET', '/privacy', (ctx) => json(privacy(ctx.env)));

route('POST', '/device/pair', async (ctx) => {
  if (!(await sec.rateHit(ctx.env.DB, 'pairing', clientAddress(ctx.request)))) {
    fail(429, 'Too many tries. Wait a few minutes, then enter the code again.');
  }
  const body = V.obj(await readJson(ctx.request));
  const code = V.str(body, 'code', { min: 4, max: 20 });
  const name = V.str(body, 'name', { max: 60, required: false, def: 'Headset' });
  let device, token;
  try {
    [device, token] = await ctx.store.redeemPairingCode(code, name);
  } catch (e) {
    if (e instanceof StoreError) fail(400, e.message);
    throw e;
  }
  const org = (await ctx.store.getOrg(device.org_id)) || {};
  await ctx.store.audit(device.org_id, `headset:${device.name}`, 'headset paired', device.name);
  return json({ token, device: { id: device.id, name: device.name }, organization: { id: org.id, name: org.name } });
});

// ---- routes: headset -------------------------------------------------------------

route('GET', '/device/me', async (ctx) => {
  const d = await currentDevice(ctx);
  const org = (await ctx.store.getOrg(d.org_id)) || {};
  return json({ device: { id: d.id, name: d.name }, organization: { id: org.id, name: org.name } });
});

route('DELETE', '/device/me', async (ctx) => {
  const d = await currentDevice(ctx, { allowEnded: true });
  await ctx.store.revokeDevice(d.org_id, d.id);
  await ctx.store.audit(d.org_id, `headset:${d.name}`, 'headset disconnected itself', d.name);
  return json({ disconnected: true });
});

route('GET', '/learners', async (ctx) => {
  const d = await currentDevice(ctx);
  const learners = await ctx.store.listLearners(d.org_id);
  return json({ learners: learners.map((l) => ({ id: l.id, name: l.name, cohort: l.cohort })) });
});

route('POST', '/learners/:id/verify-pin', async (ctx) => {
  const d = await currentDevice(ctx);
  if (!(await sec.rateHit(ctx.env.DB, 'pin', d.id))) fail(429, 'Too many PIN attempts from this headset. Wait a few minutes.');
  const pin = V.str(V.obj(await readJson(ctx.request)), 'pin', { pattern: /^\d{4}$/ });
  const result = await ctx.store.verifyPin(d.org_id, ctx.params.id, pin);
  if (result.reason === 'unknown') fail(404, 'That name is no longer on your class roster.');
  return json(result);
});

route('GET', '/protocol', async (ctx) => {
  const d = await currentDevice(ctx);
  return json(await protocol.forOrg(ctx.store, d.org_id));
});

route('PUT', '/sessions/:id', async (ctx) => {
  const d = await currentDevice(ctx);
  const sessionId = ctx.params.id;
  if (sessionId.length < 8 || sessionId.length > 64 || !/^[A-Za-z0-9-]+$/.test(sessionId) || !/[A-Za-z0-9]/.test(sessionId)) {
    fail(400, 'Run id must be 8-64 letters, digits or dashes.');
  }
  const b = V.obj(await readJson(ctx.request));
  const record = {
    id: sessionId,
    learner_id: V.str(b, 'learner_id', { min: 1, max: 40 }),
    role: V.str(b, 'role', { max: 30, required: false, def: 'Trainee' }),
    mode: V.str(b, 'mode', { required: false, def: 'assessed', pattern: /^assessed$/ }),
    headset: V.str(b, 'headset', { max: 60, required: false, def: '' }),
    started_at: utcStamp(V.str(b, 'started_at', { max: 40 }), 'started_at'),
    ended_at: utcStamp(V.str(b, 'ended_at', { max: 40 }), 'ended_at'),
    duration_s: V.int(b, 'duration_s', { min: 0, max: 24 * 3600 }),
    completed: V.bool(b, 'completed'),
    stations_completed: V.int(b, 'stations_completed', { min: 0, max: 5 }),
    events: V.list(b, 'events', 2000).map((e) => {
      V.obj(e);
      return {
        at: utcStamp(V.str(e, 'at', { max: 40 }), 'at'),
        kind: V.str(e, 'kind', { max: 40 }),
        station: V.str(e, 'station', { max: 40, required: false, def: null }),
        message: V.str(e, 'message', { max: 300, required: false, def: '' }),
      };
    }),
    instruments_seen: V.list(b, 'instruments_seen', 50).map((x) => { if (typeof x !== 'string') fail(422, 'instruments_seen must be text.'); return x; }),
    app_version: V.str(b, 'app_version', { max: 30, required: false, def: '' }),
    detection_mode: V.str(b, 'detection_mode', { max: 30, required: false, def: '' }),
  };
  const pin = V.str(b, 'pin', { required: false, def: null, pattern: /^\d{4}$/ });

  // `pin` arrives only when the learner signed in while the headset was
  // offline. Checked now; a wrong one keeps the run but marks it unconfirmed,
  // so it can't count toward anyone's competency.
  let identity = 'verified';
  if (pin !== null) {
    // Same per-headset budget as the sign-in PIN check, so uploads can't be
    // used as a second, unthrottled way to guess a PIN.
    if (!(await sec.rateHit(ctx.env.DB, 'pin', d.id))) fail(429, 'Too many PIN attempts from this headset. Wait a few minutes.');
    const check = await ctx.store.verifyPin(d.org_id, record.learner_id, pin);
    if (check.reason === 'unknown') fail(404, "That learner is no longer on this school's roster.");
    identity = check.ok ? 'verified' : 'unconfirmed';
  }
  try {
    const rubric = (await protocol.forOrg(ctx.store, d.org_id)).rubric;
    return json(await ctx.store.saveSession(d.org_id, d.id, record, rubric, identity));
  } catch (e) {
    // The learner was removed after the run. Tell the headset to stop retrying.
    if (e instanceof StoreError) fail(404, e.message);
    throw e;
  }
});

route('POST', '/ask', async (ctx) => {
  const d = await currentDevice(ctx);
  const b = V.obj(await readJson(ctx.request));
  // "question" is the student talking; other triggers are SPAI speaking up on
  // its own (starting a step), and carry no question.
  const trigger = V.str(b, 'trigger', { max: 30, required: false, def: 'question' });
  if (!Object.hasOwn(TRIGGERS, trigger)) fail(422, `Unknown trigger '${trigger}'.`);
  const question = V.str(b, 'question', { max: 500, required: trigger === 'question', def: '' });
  if (trigger === 'question' && !question.trim()) fail(422, 'question is required.');
  const station = V.str(b, 'station', { max: 60 });
  const stepIndex = V.int(b, 'step_index', { min: 0, max: 200 });
  const summary = V.str(b, 'detection_summary', { max: 800, required: false, def: '' });
  // Earlier turns of this conversation, oldest first. Older apps send none.
  const history = V.list(b, 'history', 20).map((t) => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail(422, 'history entries must be objects.');
    if (!['user', 'spai', 'assistant'].includes(t.role)) fail(422, 'history role must be user or spai.');
    if (typeof t.text !== 'string' || t.text.length > 1000) fail(422, 'history text must be text up to 1000 characters.');
    return { role: t.role, text: t.text };
  });
  // Own keys only: `in` also matches "constructor", "toString" and friends.
  if (!Object.hasOwn(STATION_SCRIPTS, station)) fail(400, `Unknown station '${station}'. Known: ${Object.keys(STATION_SCRIPTS).join(', ')}`);
  // Every question is a paid AI call; a leaked headset token shouldn't be
  // able to run up the bill.
  if (!(await sec.rateHit(ctx.env.DB, 'ask', d.id))) fail(429, 'Lots of questions at once. Give it a minute, then ask again.');
  const steps = protocol.stepsFor(await protocol.forOrg(ctx.store, d.org_id), station);
  try {
    const answer = await askLLM(ctx.env, SYSTEM_PROMPT, buildContext(station, stepIndex, summary, question, steps, trigger), cleanHistory(history));
    return json({ answer, station, step_index: stepIndex });
  } catch (e) {
    if (e instanceof LLMError) {
      console.error('Ask SPAI failed:', e.message);
      fail(503, 'AI assistant is unavailable right now.');
    }
    throw e;
  }
});

// Per-headset workflow state machine, one per headset + run (X-SPAI-Session).
const workflowKey = (ctx, d) => `${d.id}:${(ctx.request.headers.get('x-spai-session') || 'default').slice(0, 64)}`;

route('GET', '/compliance/state', async (ctx) => {
  const d = await currentDevice(ctx);
  return json(compliance.payload((await ctx.store.getWorkflow(workflowKey(ctx, d))) || compliance.freshState()));
});

route('POST', '/compliance/event', async (ctx) => {
  const d = await currentDevice(ctx);
  const b = V.obj(await readJson(ctx.request));
  const event = V.str(b, 'event');
  if (!compliance.EVENTS.includes(event)) fail(422, `Unknown event '${event}'.`);
  const step = b.step ?? null;
  if (step !== null && !compliance.STEPS.includes(step)) fail(422, `Unknown step '${step}'.`);
  const key = workflowKey(ctx, d);
  const w = (await ctx.store.getWorkflow(key)) || compliance.freshState();
  const result = compliance.processEvent(w, event, step);
  await ctx.store.saveWorkflow(key, w);
  return json({ accepted: result.accepted, message: result.message, ...compliance.payload(w) });
});

route('POST', '/compliance/reset', async (ctx) => {
  const d = await currentDevice(ctx);
  const w = compliance.freshState();
  await ctx.store.saveWorkflow(workflowKey(ctx, d), w);
  return json(compliance.payload(w));
});

route('GET', '/settings', async (ctx) => {
  await currentDevice(ctx);
  return json(SETTINGS);
});

route('PATCH', '/settings', async (ctx) => {
  await currentDevice(ctx);
  requireOperator(ctx);
  fail(409, 'This server runs no detection models; thresholds are set on the headset.');
});

route('GET', '/model/status', async (ctx) => {
  await currentDevice(ctx);
  return json({ model_loaded: false, mode: 'on-device', classes: ['glove', 'hand'], model_path: 'on-headset', confidence_threshold: SETTINGS.confidence_threshold });
});

route('GET', '/instruments', async (ctx) => {
  await currentDevice(ctx);
  const cards = instruments.allInstruments();
  return json({ count: cards.length, instruments: cards });
});

route('GET', '/instruments/:key', async (ctx) => {
  await currentDevice(ctx);
  const info = instruments.lookup(decodeURIComponent(ctx.params.key));
  if (!info) fail(404, `Unknown instrument '${ctx.params.key}'. Known: ${instruments.allInstruments().map((i) => i.key).join(', ')}`);
  return json(info);
});

// No models here: the headset checks frames itself (its default).
const noFrames = async (ctx) => {
  await currentDevice(ctx);
  fail(503, "This SPAI server doesn't check camera frames. The headset checks them itself.");
};
for (const p of ['/analyze', '/detect', '/detect-tray', '/detect/batch']) route('POST', p, noFrames);

// ---- routes: instructor page, sign-in, invites ---------------------------------------

route('GET', '/instructor', () => new Response(DASHBOARD, {
  headers: {
    'content-type': 'text/html; charset=utf-8',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; " +
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
      "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'",
  },
}));

route('GET', '/instructor/status', async (ctx) => {
  const who = await ctx.store.instructorForLogin(cookies(ctx.request)[COOKIE]);
  if (!who) return json({ signed_in: false });
  const org = (await ctx.store.getOrg(who.org_id)) || {};
  const a = access.accessOf(org);
  return json({ signed_in: true, instructor: { id: who.id, name: who.name, email: who.email, role: who.role },
    organization: { id: org.id, name: org.name },
    access: { ...a, message: a.active ? null : access.endedMessage(a) } });
});

route('POST', '/instructor/login', async (ctx) => {
  const b = V.obj(await readJson(ctx.request));
  const email = V.str(b, 'email', { max: 200 }).trim().toLowerCase();
  const password = V.str(b, 'password', { max: 200 });
  const okEmail = await sec.rateHit(ctx.env.DB, 'login', 'email:' + email);
  const okIp = okEmail && (await sec.rateHit(ctx.env.DB, 'login', 'ip:' + clientAddress(ctx.request)));
  if (!okEmail || !okIp) fail(429, 'Too many sign-in attempts. Wait a few minutes and try again.');
  const who = await ctx.store.authenticate(email, password);
  if (!who) fail(401, "That email and password don't match an active account.");
  const token = await ctx.store.createLogin(who.id);
  await audit(ctx, who, 'signed in');
  return json({ signed_in: true }, 200, { 'set-cookie': loginCookie(ctx.request, token) });
});

route('POST', '/instructor/logout', async (ctx) => {
  await ctx.store.endLogin(cookies(ctx.request)[COOKIE]);
  return json({ signed_in: false }, 200, { 'set-cookie': clearCookie });
});

route('GET', '/instructor/invite/:token', async (ctx) => {
  const invite = await ctx.store.peekInvite(decodeURIComponent(ctx.params.token));
  if (!invite) fail(404, 'This invite link has expired or was already used. Ask your admin for a new one.');
  return json(invite);
});

route('POST', '/instructor/invite/:token', async (ctx) => {
  if (!(await sec.rateHit(ctx.env.DB, 'login', 'ip:' + clientAddress(ctx.request)))) fail(429, 'Too many attempts. Wait a few minutes.');
  const b = V.obj(await readJson(ctx.request));
  const name = V.str(b, 'name', { min: 1, max: 120 });
  const password = V.str(b, 'password', { max: 200 });
  let who;
  try {
    who = await ctx.store.acceptInvite(decodeURIComponent(ctx.params.token), name, password);
  } catch (e) {
    if (e instanceof StoreError) fail(400, e.message);
    throw e;
  }
  const token = await ctx.store.createLogin(who.id);
  await audit(ctx, who, 'joined', `as ${who.role}`);
  return json({ signed_in: true }, 200, { 'set-cookie': loginCookie(ctx.request, token) });
});

// ---- routes: dashboard API -------------------------------------------------------------

const API = '/instructor/api';
const storeFail = (e, status = 400) => { if (e instanceof StoreError) fail(status, e.message); throw e; };

async function learnerOr404(ctx, who, id) {
  const learner = await ctx.store.getLearner(who.org_id, id);
  if (!learner) fail(404, "That learner isn't on your roster.");
  return learner;
}

route('POST', `${API}/account/password`, async (ctx) => {
  const who = await currentInstructor(ctx, { allowEnded: true });
  const b = V.obj(await readJson(ctx.request));
  try {
    await ctx.store.setPassword(who.id, V.str(b, 'current', { max: 200 }), V.str(b, 'new', { max: 200 }));
  } catch (e) { storeFail(e); }
  await audit(ctx, who, 'changed password');
  // Other browsers were signed out; keep this one.
  const token = await ctx.store.createLogin(who.id);
  return json({ changed: true }, 200, { 'set-cookie': loginCookie(ctx.request, token) });
});

route('GET', `${API}/overview`, async (ctx) => {
  const who = await currentInstructor(ctx);
  return json(await ctx.store.overview(who.org_id));
});

route('POST', `${API}/learners`, async (ctx) => {
  const who = await currentInstructor(ctx);
  const b = V.obj(await readJson(ctx.request));
  const names = V.list(b, 'names', 200);
  if (!names.length) fail(422, 'names needs at least one entry.');
  const cohort = V.str(b, 'cohort', { max: 60, required: false, def: '' });
  const plan = access.accessOf(await ctx.store.getOrg(who.org_id));
  if (plan.max_learners !== null) {
    const have = (await ctx.store.listLearners(who.org_id)).filter((l) => !l.is_demo).length;
    const adding = names.filter((n) => typeof n === 'string' && n.trim()).length;
    if (have + adding > plan.max_learners) {
      fail(403, `Your plan covers ${plan.max_learners} students and you have ${have}. Remove some, or contact SPAI to add more.`);
    }
  }
  const added = [];
  for (const name of names) {
    if (typeof name !== 'string') fail(422, 'names must be text.');
    if (name.trim()) added.push(await ctx.store.addLearner(who.org_id, name, cohort));
  }
  if (!added.length) fail(400, 'Enter at least one name.');
  await audit(ctx, who, 'added learners', `${added.length} to '${cohort}'`);
  return json({ added });
});

route('GET', `${API}/learners/:id`, async (ctx) => {
  const who = await currentInstructor(ctx);
  const learner = await learnerOr404(ctx, who, ctx.params.id);
  const sessions = await ctx.store.listSessions(who.org_id, learner.id);
  const assessedOldestFirst = sessions.filter((s) => s.mode === 'assessed').reverse();
  const signed = Object.fromEntries((await ctx.store.listSignoffs(who.org_id, learner.id)).map((so) => [so.station, so]));
  const skills = scoring.stationSkills(assessedOldestFirst).map((k) => ({ ...k, signoff: signoffView(signed[k.station]) }));
  return json({ learner, sessions, skills });
});

// A teacher's sign-off at one station. Any teacher or admin can give or take
// one back; the skill level at the time is kept beside it, so a sign-off
// given before the data agreed is visible as such.
route('PUT', `${API}/learners/:id/signoffs/:station`, async (ctx) => {
  const who = await currentInstructor(ctx);
  const learner = await learnerOr404(ctx, who, ctx.params.id);
  const station = ctx.params.station;
  if (!scoring.STATIONS.includes(station)) fail(404, 'No such station.');
  const b = V.obj(await readJson(ctx.request));
  const note = V.str(b, 'note', { max: 300, required: false, def: '' });
  const runs = (await ctx.store.listSessions(who.org_id, learner.id)).filter((s) => s.mode === 'assessed').reverse();
  const level = scoring.stationSkills(runs).find((k) => k.station === station).level;
  await ctx.store.signOff(who.org_id, learner.id, station, who, note, level);
  await audit(ctx, who, 'signed off a station', `${learner.name}: ${scoring.STATION_TITLES[station]}`);
  return json({ signed: true, level_at_signoff: level });
});

route('DELETE', `${API}/learners/:id/signoffs/:station`, async (ctx) => {
  const who = await currentInstructor(ctx);
  const learner = await learnerOr404(ctx, who, ctx.params.id);
  if (!scoring.STATIONS.includes(ctx.params.station)) fail(404, 'No such station.');
  const removed = await ctx.store.removeSignoff(who.org_id, learner.id, ctx.params.station);
  if (removed) await audit(ctx, who, 'removed a sign-off', `${learner.name}: ${scoring.STATION_TITLES[ctx.params.station]}`);
  return json({ removed: removed > 0 });
});

route('POST', `${API}/learners/:id/reset-pin`, async (ctx) => {
  const who = await currentInstructor(ctx);
  const learner = await learnerOr404(ctx, who, ctx.params.id);
  const pin = await ctx.store.resetPin(who.org_id, learner.id);
  await audit(ctx, who, 'issued a new PIN', learner.name);
  return json({ learner, pin });
});

route('DELETE', `${API}/learners/:id`, async (ctx) => {
  const who = await requireAdmin(ctx, { allowEnded: true });
  const learner = await learnerOr404(ctx, who, ctx.params.id);
  await ctx.store.deleteLearner(who.org_id, learner.id);
  await audit(ctx, who, 'erased a learner and their runs', learner.name);
  return json({ deleted: true });
});

route('GET', `${API}/learners/:id/export`, async (ctx) => {
  const who = await currentInstructor(ctx, { allowEnded: true });
  const learner = await learnerOr404(ctx, who, ctx.params.id);
  const sessions = await ctx.store.learnerRecord(who.org_id, learner.id);
  const signoffs = (await ctx.store.listSignoffs(who.org_id, learner.id)).map((so) => ({ station: so.station, ...signoffView(so) }));
  await audit(ctx, who, "exported a learner's record", learner.name);
  return new Response(JSON.stringify({ learner, sessions, signoffs }, null, 2), {
    headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="spai-learner-${learner.id}.json"` },
  });
});

route('GET', `${API}/sessions/:id`, async (ctx) => {
  const who = await currentInstructor(ctx);
  const session = await ctx.store.getSession(who.org_id, ctx.params.id);
  if (!session) fail(404, "That run doesn't exist.");
  return json(session);
});

route('DELETE', `${API}/sessions/:id`, async (ctx) => {
  const who = await requireAdmin(ctx, { allowEnded: true });
  if (!(await ctx.store.deleteSession(who.org_id, ctx.params.id))) fail(404, "That run doesn't exist.");
  await audit(ctx, who, 'deleted a run', ctx.params.id);
  return json({ deleted: true });
});

// Stop a name like '=HYPERLINK(...)' being run as a formula in a spreadsheet.
const safeCell = (v) => (['=', '+', '-', '@', '\t', '\r'].includes(String(v).slice(0, 1)) ? "'" + v : String(v));
const csvField = (v) => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

route('GET', `${API}/export.csv`, async (ctx) => {
  const who = await currentInstructor(ctx, { allowEnded: true });
  const header = ['learner', 'cohort', 'date', 'result', 'score', 'completed', 'stations_completed',
    'contamination_events', 'duration_minutes', 'identity', 'instruments_recognised', 'headset', 'run_id'];
  const cohorts = Object.fromEntries((await ctx.store.listLearners(who.org_id)).map((l) => [l.id, l.cohort]));
  const rows = (await ctx.store.listSessions(who.org_id, null, 100000)).map((s) => [
    safeCell(s.learner_name), safeCell(cohorts[s.learner_id] || ''), s.started_at, s.verdict_label, s.score,
    s.completed ? 'yes' : 'no', s.stations_completed, s.contamination_count, (Math.round(s.duration_s / 6) / 10).toFixed(1),
    s.identity, safeCell(s.instruments_seen.join('; ')), safeCell(s.headset), s.id,
  ]);
  await audit(ctx, who, 'exported all runs as CSV');
  const text = [header, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
  return new Response(text, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="spai-runs.csv"' } });
});

// One row per learner, for a school's own gradebook or LMS: where each
// student stands now, how far they've come, and every station's skill level.
route('GET', `${API}/gradebook.csv`, async (ctx) => {
  const who = await currentInstructor(ctx, { allowEnded: true });
  const o = await ctx.store.overview(who.org_id);
  const header = ['learner', 'cohort', 'competent', 'assessed_runs', 'completed_runs', 'first_score', 'latest_score',
    'best_score', 'average_score', 'stations_mastered', 'stations_signed_off', ...scoring.STATIONS.map((k) => `skill_${k}`),
    ...scoring.STATIONS.map((k) => `signed_off_${k}`), 'last_run', 'learner_id'];
  const rows = o.roster.filter((r) => !r.is_demo).map((r) => [
    safeCell(r.name), safeCell(r.cohort || ''), r.competent ? 'yes' : 'no', r.runs, r.completed_runs,
    r.first_score ?? '', r.latest_score ?? '', r.best_score ?? '', r.average_score ?? '',
    r.skills.filter((k) => k.level === 'mastered').length, r.signed_off, ...r.skills.map((k) => k.label),
    ...r.skills.map((k) => (k.signoff ? `${safeCell(k.signoff.by)} ${k.signoff.at.slice(0, 10)}` : '')), r.last_run_at || '', r.id,
  ]);
  await audit(ctx, who, 'exported the gradebook as CSV');
  const text = [header, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
  return new Response(text, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="spai-gradebook.csv"' } });
});

route('DELETE', `${API}/demo`, async (ctx) => {
  const who = await requireAdmin(ctx);
  const removed = await ctx.store.deleteDemoData(who.org_id);
  await audit(ctx, who, 'removed sample data', `${removed} learners`);
  return json({ deleted_learners: removed });
});

route('GET', `${API}/protocol`, async (ctx) => {
  const who = await currentInstructor(ctx);
  return json({ ...(await protocol.forOrg(ctx.store, who.org_id)), catalog: instruments.allInstruments().map((i) => ({ key: i.key, name: i.name })) });
});

route('PUT', `${API}/protocol`, async (ctx) => {
  const who = await requireAdmin(ctx);
  let saved;
  try {
    saved = await protocol.saveForOrg(ctx.store, who.org_id, await readJson(ctx.request), who.email);
  } catch (e) {
    if (e instanceof protocol.ProtocolError || e instanceof TypeError) fail(422, e.message);
    throw e;
  }
  await audit(ctx, who, 'edited the protocol', `version ${saved.version}`);
  return json(saved);
});

route('POST', `${API}/protocol/reset`, async (ctx) => {
  const who = await requireAdmin(ctx);
  await audit(ctx, who, 'reset the protocol to standard');
  return json(await protocol.resetForOrg(ctx.store, who.org_id));
});

route('GET', `${API}/headsets`, async (ctx) => {
  const who = await currentInstructor(ctx);
  return json({ headsets: await ctx.store.listDevices(who.org_id) });
});

route('POST', `${API}/headsets/pairing-code`, async (ctx) => {
  const who = await requireAdmin(ctx);
  const plan = access.accessOf(await ctx.store.getOrg(who.org_id));
  if (plan.max_headsets !== null && (await ctx.store.listDevices(who.org_id)).length >= plan.max_headsets) {
    fail(403, `Your plan covers ${plan.max_headsets} headset${plan.max_headsets === 1 ? '' : 's'}, and they're all connected. Disconnect one, or contact SPAI to add more.`);
  }
  const code = await ctx.store.createPairingCode(who.org_id);
  await audit(ctx, who, 'created a headset pairing code');
  // Shown with this server's address, which the headset also needs.
  return json({ ...code, server: ctx.url.origin });
});

route('PATCH', `${API}/headsets/:id`, async (ctx) => {
  const who = await requireAdmin(ctx);
  const name = V.str(V.obj(await readJson(ctx.request)), 'name', { min: 1, max: 60 });
  let found;
  try {
    found = await ctx.store.renameDevice(who.org_id, ctx.params.id, name);
  } catch (e) { storeFail(e); }
  if (!found) fail(404, "That headset isn't connected to your organization.");
  await audit(ctx, who, 'renamed a headset', name);
  return json({ renamed: true });
});

route('DELETE', `${API}/headsets/:id`, async (ctx) => {
  const who = await requireAdmin(ctx);
  if (!(await ctx.store.revokeDevice(who.org_id, ctx.params.id))) fail(404, "That headset isn't connected to your organization.");
  await audit(ctx, who, 'disconnected a headset', ctx.params.id);
  return json({ disconnected: true });
});

route('GET', `${API}/team`, async (ctx) => {
  const who = await currentInstructor(ctx);
  return json({ instructors: await ctx.store.listInstructors(who.org_id), you: who.id });
});

route('POST', `${API}/team/invite`, async (ctx) => {
  const who = await requireAdmin(ctx);
  const b = V.obj(await readJson(ctx.request));
  const email = V.str(b, 'email', { max: 200 });
  const role = V.str(b, 'role', { required: false, def: 'instructor', pattern: /^(admin|instructor)$/ });
  let token;
  try {
    token = await ctx.store.createInvite(who.org_id, email, role);
  } catch (e) { storeFail(e); }
  await audit(ctx, who, 'invited an instructor', `${email.trim().toLowerCase()} as ${role}`);
  return json({ link: `${ctx.url.origin}/instructor#invite/${token}`, expires_in_days: 7 });
});

route('PATCH', `${API}/team/:id`, async (ctx) => {
  const who = await requireAdmin(ctx);
  const id = ctx.params.id;
  if (id === who.id) fail(400, "You can't change your own access. Ask another admin.");
  const b = V.obj(await readJson(ctx.request));
  const role = V.str(b, 'role', { required: false, def: null, pattern: /^(admin|instructor)$/ });
  const disabled = b.disabled === undefined || b.disabled === null ? null : V.bool(b, 'disabled');
  let member = await ctx.store.getInstructor(who.org_id, id);
  if (!member) fail(404, "That instructor isn't in your organization.");
  try {
    if (role !== null) {
      member = await ctx.store.setRole(who.org_id, id, role);
      await audit(ctx, who, 'changed a role', `${member.email} → ${role}`);
    }
    if (disabled !== null) {
      member = await ctx.store.setDisabled(who.org_id, id, disabled);
      await audit(ctx, who, disabled ? 'removed access' : 'restored access', member.email);
    }
  } catch (e) { storeFail(e); }
  return json(member);
});

route('GET', `${API}/activity`, async (ctx) => {
  const who = await requireAdmin(ctx);
  return json({ events: await ctx.store.listAudit(who.org_id) });
});

// ---- routes: operator (npm run admin) ------------------------------------------------------

route('GET', '/operator/orgs', async (ctx) => {
  requireOperator(ctx);
  const orgs = await ctx.store.listOrgs();
  const out = [];
  for (const org of orgs) {
    const [people, learners, headsets] = await Promise.all([
      ctx.store.listInstructors(org.id), ctx.store.listLearners(org.id), ctx.store.listDevices(org.id),
    ]);
    out.push({ ...org, access: access.accessOf(org), instructors: people.length, admins: people.filter((p) => p.role === 'admin' && !p.disabled).length,
      learners: learners.length, headsets: headsets.length, has_demo_data: learners.some((l) => l.is_demo) });
  }
  return json({ orgs: out });
});

// Add a school and an invite link for its first admin.
route('POST', '/operator/orgs', async (ctx) => {
  requireOperator(ctx);
  const b = V.obj(await readJson(ctx.request));
  let org, token;
  try {
    org = await ctx.store.createOrg(V.str(b, 'name', { max: 120 }));
    token = await ctx.store.createInvite(org.id, V.str(b, 'admin_email', { max: 200 }), 'admin');
  } catch (e) { storeFail(e); }
  return json({ org, link: `${ctx.url.origin}/instructor#invite/${token}`, expires_in_days: 7 });
});

// Juan's controls: a school's plan, the last day of its access, its limits,
// and a switch to pause it now. Send only what changes.
route('PATCH', '/operator/orgs/:id/access', async (ctx) => {
  requireOperator(ctx);
  const org = await ctx.store.getOrg(ctx.params.id);
  if (!org) fail(404, 'No organization with that id.');
  const b = V.obj(await readJson(ctx.request));
  const limit = (k) => {
    if (!(k in b)) return undefined;
    if (b[k] === null) return null;
    if (!Number.isInteger(b[k]) || b[k] < 0 || b[k] > 100000) fail(422, `${k} must be a whole number, or null for no limit.`);
    return b[k];
  };
  const change = {
    plan: 'plan' in b ? V.str(b, 'plan', { max: 40, pattern: /^[a-z0-9][a-z0-9 _-]*$/i }) : undefined,
    access_until: undefined,
    suspended: 'suspended' in b ? Boolean(b.suspended) : undefined,
    max_learners: limit('max_learners'),
    max_headsets: limit('max_headsets'),
  };
  if ('access_until' in b) {
    try { change.access_until = access.parseDate(b.access_until); } catch (e) { fail(422, e.message); }
  }
  const updated = await ctx.store.setAccess(org.id, change);
  const detail = Object.entries(change).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join(', ');
  await ctx.store.audit(org.id, 'operator', 'access changed', detail);
  return json({ org: updated, access: access.accessOf(updated) });
});

route('DELETE', '/operator/orgs/:id', async (ctx) => {
  requireOperator(ctx);
  if (!(await ctx.store.deleteOrg(ctx.params.id))) fail(404, 'No organization with that id.');
  return json({ deleted: true });
});

route('POST', '/operator/orgs/:id/invite', async (ctx) => {
  requireOperator(ctx);
  const org = await ctx.store.getOrg(ctx.params.id);
  if (!org) fail(404, 'No organization with that id.');
  const b = V.obj(await readJson(ctx.request));
  let token;
  try {
    token = await ctx.store.createInvite(org.id, V.str(b, 'email', { max: 200 }), V.str(b, 'role', { required: false, def: 'admin', pattern: /^(admin|instructor)$/ }));
  } catch (e) { storeFail(e); }
  return json({ org, link: `${ctx.url.origin}/instructor#invite/${token}`, expires_in_days: 7 });
});

// Go / no-go for the server, in plain words.
route('GET', '/operator/doctor', async (ctx) => {
  requireOperator(ctx);
  const checks = [];
  const line = (ok, text, fix = '') => checks.push({ ok, text, fix: ok === true ? '' : fix });
  line(true, 'Database connected');
  line(ctx.env.PIN_PEPPER ? true : false, ctx.env.PIN_PEPPER ? 'PIN secret is set' : 'PIN secret is missing',
    'Set it once with: wrangler secret put PIN_PEPPER (before adding learners).');
  line(ctx.env.GEMINI_API_KEY ? true : null, ctx.env.GEMINI_API_KEY ? 'Ask SPAI has an AI key' : 'Ask SPAI has no AI key',
    'Set it with: wrangler secret put GEMINI_API_KEY. Everything else works without it.');
  line(ctx.env.RETENTION_DAYS ? true : null, ctx.env.RETENTION_DAYS ? `Runs kept ${ctx.env.RETENTION_DAYS} days` : 'Runs kept until deleted',
    "Optional: set RETENTION_DAYS in wrangler.toml to match the school's records policy.");
  line(null, 'Camera frames are checked on the headset only', 'This server runs no detection models.');
  const orgs = await ctx.store.listOrgs();
  line(orgs.length ? true : false, `${orgs.length} organization(s)`, 'Create one: npm run admin create-org');
  return json({ checks, problems: checks.filter((c) => c.ok === false).length });
});

route('POST', '/operator/housekeeping', async (ctx) => {
  requireOperator(ctx);
  const b = await readJson(ctx.request).catch(() => ({}));
  const days = Number.isInteger(b?.retention_days) ? b.retention_days : Number(ctx.env.RETENTION_DAYS) || 0;
  return json({ purged_runs: await ctx.store.housekeeping(days) });
});

// Demo school, built one learner per request.
route('POST', '/operator/demo/start', async (ctx) => {
  requireOperator(ctx);
  const b = await readJson(ctx.request).catch(() => ({}));
  let org = b?.org_id ? await ctx.store.getOrg(b.org_id) : (await ctx.store.listOrgs()).find((o) => o.name === demo.ORG_NAME);
  let signIn = null;
  if (!org && b?.org_id) fail(404, 'No organization with that id.');
  if (!org) {
    org = await ctx.store.createOrg(demo.ORG_NAME);
    // A random password, shown once: this server is public, so the demo
    // admin can't use a well-known one.
    const password = sec.randomToken(12);
    await ctx.store.createInstructor(org.id, demo.ADMIN_EMAIL, 'Demo Admin', 'admin', password);
    signIn = { email: demo.ADMIN_EMAIL, password };
  }
  const cleared = await ctx.store.deleteDemoData(org.id);
  return json({ org, sign_in: signIn, cleared_learners: cleared, learners: demo.LEARNERS.length });
});

route('POST', '/operator/demo/learner', async (ctx) => {
  requireOperator(ctx);
  const b = V.obj(await readJson(ctx.request));
  const index = V.int(b, 'index', { min: 0, max: demo.LEARNERS.length - 1 });
  if (!(await ctx.store.getOrg(V.str(b, 'org_id')))) fail(404, 'No organization with that id.');
  return json(await demo.seedLearner(ctx.store, b.org_id, index));
});

route('POST', '/operator/demo/finish', async (ctx) => {
  requireOperator(ctx);
  const b = V.obj(await readJson(ctx.request));
  if (!(await ctx.store.getOrg(V.str(b, 'org_id')))) fail(404, 'No organization with that id.');
  return json({ pairing: await ctx.store.createPairingCode(b.org_id) });
});

route('POST', '/operator/demo/live-run', async (ctx) => {
  requireOperator(ctx);
  const b = V.obj(await readJson(ctx.request));
  const run = await demo.liveRun(ctx.store, V.str(b, 'org_id'), V.str(b, 'name'), !b.rough);
  if (!run) fail(404, 'No sample learner with that name.');
  return json(run);
});

// Local tests only: clear rate limits between tests (enabled by .dev.vars).
route('POST', '/operator/test/reset-limits', async (ctx) => {
  requireOperator(ctx);
  if (ctx.env.ALLOW_TEST_RESET !== '1') fail(404, 'Not found');
  await ctx.env.DB.prepare('DELETE FROM rate_hits').run();
  return json({ ok: true });
});

// ---- dispatch -----------------------------------------------------------------------

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname;
  let methodMismatch = false;
  for (const r of routes) {
    const m = path.match(r.pattern);
    if (!m) continue;
    if (r.method !== request.method && !(request.method === 'HEAD' && r.method === 'GET')) { methodMismatch = true; continue; }
    const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
    return r.handler({ request, env, url, params, store: new Store(env) });
  }
  if (methodMismatch) fail(405, 'Method Not Allowed');
  fail(404, 'Not Found');
}

export default {
  async fetch(request, env) {
    let response;
    try {
      response = await handle(request, env);
    } catch (e) {
      if (e instanceof HttpError) response = json({ detail: e.message }, e.status);
      else {
        console.error('Unhandled error:', e?.stack || e);
        response = json({ detail: 'Internal Server Error' }, 500);
      }
    }
    // Nothing here should be cached by a shared proxy or a back button:
    // it is all student records or live state.
    // Plus the baseline browser protections on every response, not just the
    // dashboard page.
    response = new Response(response.body, response);
    const set = (k, v) => { if (!response.headers.has(k)) response.headers.set(k, v); };
    set('cache-control', 'no-store');
    set('x-content-type-options', 'nosniff');
    set('x-frame-options', 'DENY');
    set('referrer-policy', 'no-referrer');
    if (new URL(request.url).protocol === 'https:') set('strict-transport-security', 'max-age=31536000');
    return response;
  },

  // Daily housekeeping: retention, expired sign-ins and codes, old rate-limit and workflow rows.
  async scheduled(_event, env) {
    const purged = await new Store(env).housekeeping(Number(env.RETENTION_DAYS) || 0);
    if (purged) console.log(`Retention: removed ${purged} run(s).`);
  },
};
