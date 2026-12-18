// Test helpers. The suite talks to a running server over HTTP, exactly as a
// headset and the dashboard do. Start one first:  npm run dev
//
//   SPAI_TEST_SERVER   default http://127.0.0.1:8787
//   SPAI_OPERATOR_KEY  default local-operator-key (from .dev.vars)

export const BASE = (process.env.SPAI_TEST_SERVER || 'http://127.0.0.1:8787').replace(/\/$/, '');
const OPERATOR = process.env.SPAI_OPERATOR_KEY || 'local-operator-key';
export const ADMIN_PASSWORD = 'correct-horse-battery';

let counter = 0;
export const unique = (prefix) => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

// A small client with its own cookie jar and default headers.
export class Client {
  constructor(headers = {}) {
    this.headers = headers;
    this.cookie = '';
  }
  async req(method, path, { json, headers = {}, raw } = {}) {
    const h = { ...this.headers, ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (json !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : raw, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: res.status, json: body, text, headers: res.headers };
  }
  get(p, o) { return this.req('GET', p, o); }
  post(p, json, o = {}) { return this.req('POST', p, { ...o, json }); }
  put(p, json, o = {}) { return this.req('PUT', p, { ...o, json }); }
  patch(p, json, o = {}) { return this.req('PATCH', p, { ...o, json }); }
  delete(p, o) { return this.req('DELETE', p, o); }
}

export const operator = new Client({ 'x-spai-operator': OPERATOR });

export async function resetLimits() {
  const r = await operator.post('/operator/test/reset-limits', {});
  if (r.status !== 200) throw new Error('Start the local server with .dev.vars (ALLOW_TEST_RESET=1): npm run dev');
}

// One organization with a signed-in admin and a paired headset.
export class School {
  static async create(name = 'Test School') {
    const s = new School();
    s.name = name;
    s.email = `${unique('admin')}@school.edu`;
    const made = await operator.post('/operator/orgs', { name, admin_email: s.email });
    s.org = made.json.org;
    s.admin = new Client();
    const token = made.json.link.split('#invite/')[1];
    const joined = await s.admin.post(`/instructor/invite/${token}`, { name: 'Admin ' + name, password: ADMIN_PASSWORD });
    if (joined.status !== 200) throw new Error('admin setup failed: ' + joined.text);
    s.adminUser = (await s.admin.get('/instructor/status')).json.instructor;
    const code = (await s.admin.post('/instructor/api/headsets/pairing-code', {})).json.code;
    const paired = await new Client().post('/device/pair', { code, name: 'Lab headset 1' });
    s.token = paired.json.token;
    s.headset = new Client({ authorization: `Bearer ${s.token}` });
    await resetLimits();
    return s;
  }
  async addLearner(name = 'Avery Chen', cohort = 'Fall A') {
    return (await this.admin.post('/instructor/api/learners', { names: [name], cohort })).json.added[0];
  }
  async session(id) {
    const r = await this.admin.get(`/instructor/api/sessions/${id}`);
    return r.status === 200 ? r.json : null;
  }
}

export const STATIONS = ['decontamination', 'inspection', 'tray_assembly', 'packaging', 'seal_validation'];
export const ev = (kind, station, at = '2026-11-12T10:00:00+00:00') => ({ at, kind, station, message: kind });

export function cleanRun(learnerId, over = {}) {
  const events = [];
  for (const key of STATIONS) events.push(ev('station_start', key), ev('station_complete', key));
  return {
    learner_id: learnerId, started_at: '2026-11-12T10:00:00+00:00', ended_at: '2026-11-12T10:20:00+00:00',
    duration_s: 1200, completed: true, stations_completed: 5, events, ...over,
  };
}

export const runId = (prefix) => `${prefix}-${unique('r').replace(/[^A-Za-z0-9-]/g, '')}`.slice(0, 60);
export const wrongPin = (pin) => (pin !== '0000' ? '0000' : '1111');
