// Persistent records for every school on one SPAI server, in Cloudflare D1.
// Port of backend/app/store.py. Every read and write takes the organization's
// id and filters on it: there is no query here that can return one school's
// rows to another school (test/tenancy.test.mjs tries).

import * as scoring from './scoring.js';
import * as sec from './security.js';

export const LOGIN_TTL = 12 * 3600;
const INVITE_TTL = 7 * 24 * 3600;
const PAIRING_TTL = 10 * 60;
export const PIN_MAX_FAILURES = 5;
const PIN_LOCK_SECONDS = 10 * 60;
const MIN_PASSWORD_LENGTH = 10;

export const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
const now = () => Math.floor(Date.now() / 1000);
const byNameNocase = 'ORDER BY name COLLATE NOCASE';

export class StoreError extends Error {}

const instructorRow = (r) => ({
  id: r.id, org_id: r.org_id, email: r.email, name: r.name, role: r.role,
  disabled: Boolean(r.disabled), created_at: r.created_at,
});
const learnerRow = (r) => ({
  id: r.id, name: r.name, cohort: r.cohort, is_demo: Boolean(r.is_demo),
  created_at: r.created_at, locked: r.locked_until > now(),
});
const signoffView = (so) => (so ? { by: so.instructor, at: so.signed_at, note: so.note, level_at_signoff: so.level_at_signoff } : null);
export { signoffView };

function sessionRow(r) {
  const detail = JSON.parse(r.detail || '{}');
  return {
    id: r.id, learner_id: r.learner_id, learner_name: r.learner_name,
    identity: r.identity, role: r.role, mode: r.mode, headset: r.headset,
    started_at: r.started_at, ended_at: r.ended_at, duration_s: r.duration_s,
    completed: Boolean(r.completed), stations_completed: r.stations_completed,
    contamination_count: r.contamination_count, score: r.score, verdict: r.verdict,
    verdict_label: scoring.VERDICT_LABELS[r.verdict] || r.verdict,
    result: detail.result || {},
    instruments_seen: detail.instruments_seen || [],
    app_version: detail.app_version || '',
    detection_mode: detail.detection_mode || '',
  };
}

export class Store {
  constructor(env) {
    this.DB = env.DB;
    // PINs need the PIN_PEPPER secret. Only local development may run without it.
    this.pepper = env.PIN_PEPPER || (env.ALLOW_TEST_RESET === '1' ? 'dev-only-pepper' : null);
  }

  needPepper() {
    if (!this.pepper) throw new StoreError("This server isn't finished being set up (PIN_PEPPER is missing). Ask the SPAI operator.");
    return this.pepper;
  }

  q(sql, ...args) { return this.DB.prepare(sql).bind(...args); }
  async one(sql, ...args) { return (await this.q(sql, ...args).first()) || null; }
  async all(sql, ...args) { return (await this.q(sql, ...args).all()).results; }
  async write(sql, ...args) { return (await this.q(sql, ...args).run()).meta.changes || 0; }

  // ---- organizations -------------------------------------------------------

  async createOrg(name) {
    name = String(name || '').trim();
    if (!name) throw new StoreError('An organization needs a name.');
    const org = { id: sec.newId(), name: name.slice(0, 120), created_at: nowIso() };
    await this.write('INSERT INTO orgs (id, name, created_at) VALUES (?, ?, ?)', org.id, org.name, org.created_at);
    return org;
  }
  // Permanently erase a school and everything that belongs to it.
  async deleteOrg(orgId) {
    const tables = ['events', 'sessions', 'signoffs', 'learners', 'logins', 'invites', 'devices', 'pairing_codes', 'protocols', 'audit'];
    const stmts = tables.map((t) => t === 'logins'
      ? this.q('DELETE FROM logins WHERE instructor_id IN (SELECT id FROM instructors WHERE org_id = ?)', orgId)
      : this.q(`DELETE FROM ${t} WHERE org_id = ?`, orgId));
    stmts.push(this.q('DELETE FROM instructors WHERE org_id = ?', orgId), this.q('DELETE FROM orgs WHERE id = ?', orgId));
    const results = await this.DB.batch(stmts);
    return results.at(-1).meta.changes > 0;
  }

  getOrg(orgId) { return this.one('SELECT * FROM orgs WHERE id = ?', orgId); }

  // The operator's controls over a school's access. Only fields given change.
  async setAccess(orgId, { plan, access_until, suspended, max_learners, max_headsets }) {
    const sets = [], args = [];
    const put = (col, v) => { if (v !== undefined) { sets.push(`${col} = ?`); args.push(v); } };
    put('plan', plan); put('access_until', access_until);
    put('suspended', suspended === undefined ? undefined : (suspended ? 1 : 0));
    put('max_learners', max_learners); put('max_headsets', max_headsets);
    if (sets.length) await this.write(`UPDATE orgs SET ${sets.join(', ')} WHERE id = ?`, ...args, orgId);
    return this.getOrg(orgId);
  }
  listOrgs() { return this.all(`SELECT * FROM orgs ${byNameNocase}`); }

  // ---- instructors ---------------------------------------------------------

  async createInstructor(orgId, email, name, role, password) {
    email = String(email).trim().toLowerCase();
    name = String(name).trim();
    if (!['admin', 'instructor'].includes(role)) throw new StoreError('Role must be admin or instructor.');
    if (!email.includes('@') || email.length > 200) throw new StoreError('Enter a valid email address.');
    if (!name) throw new StoreError('Enter your name.');
    if (String(password).length < MIN_PASSWORD_LENGTH) throw new StoreError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
    if (await this.one('SELECT 1 FROM instructors WHERE email = ?', email)) throw new StoreError('An account with that email already exists.');
    const row = { id: sec.newId(), org_id: orgId, email, name: name.slice(0, 120), role };
    await this.write('INSERT INTO instructors (id, org_id, email, name, role, pw_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      row.id, orgId, email, row.name, role, await sec.hashPassword(password), nowIso());
    return row;
  }

  async authenticate(email, password) {
    const row = await this.one('SELECT * FROM instructors WHERE email = ?', String(email).trim().toLowerCase());
    // Hash even when the email is unknown, so timing doesn't reveal which emails exist.
    const stored = row ? row.pw_hash : await sec.hashPassword('unknown-account-placeholder');
    if (!(await sec.checkPassword(password, stored)) || !row || row.disabled) return null;
    return instructorRow(row);
  }

  async getInstructor(orgId, id) {
    const r = await this.one('SELECT * FROM instructors WHERE id = ? AND org_id = ?', id, orgId);
    return r ? instructorRow(r) : null;
  }
  async listInstructors(orgId) {
    return (await this.all(`SELECT * FROM instructors WHERE org_id = ? ${byNameNocase}`, orgId)).map(instructorRow);
  }

  async setPassword(id, current, next) {
    const row = await this.one('SELECT * FROM instructors WHERE id = ?', id);
    if (!row || !(await sec.checkPassword(current, row.pw_hash))) throw new StoreError("Your current password isn't right.");
    if (String(next).length < MIN_PASSWORD_LENGTH) throw new StoreError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
    // Changing a password signs out every other browser.
    await this.DB.batch([
      this.q('UPDATE instructors SET pw_hash = ? WHERE id = ?', await sec.hashPassword(next), id),
      this.q('DELETE FROM logins WHERE instructor_id = ?', id),
    ]);
  }

  async activeAdmins(orgId) {
    return (await this.one("SELECT COUNT(*) AS n FROM instructors WHERE org_id = ? AND role = 'admin' AND disabled = 0", orgId)).n;
  }

  async setDisabled(orgId, id, disabled) {
    const target = await this.getInstructor(orgId, id);
    if (!target) throw new StoreError("That instructor isn't in your organization.");
    if (disabled && target.role === 'admin' && (await this.activeAdmins(orgId)) <= 1) {
      throw new StoreError('This is the only admin. Make someone else an admin first.');
    }
    const stmts = [this.q('UPDATE instructors SET disabled = ? WHERE id = ? AND org_id = ?', disabled ? 1 : 0, id, orgId)];
    if (disabled) stmts.push(this.q('DELETE FROM logins WHERE instructor_id = ?', id));
    await this.DB.batch(stmts);
    return this.getInstructor(orgId, id);
  }

  async setRole(orgId, id, role) {
    const target = await this.getInstructor(orgId, id);
    if (!target) throw new StoreError("That instructor isn't in your organization.");
    if (!['admin', 'instructor'].includes(role)) throw new StoreError('Role must be admin or instructor.');
    if (target.role === 'admin' && role !== 'admin' && (await this.activeAdmins(orgId)) <= 1) {
      throw new StoreError('This is the only admin. Make someone else an admin first.');
    }
    await this.write('UPDATE instructors SET role = ? WHERE id = ? AND org_id = ?', role, id, orgId);
    return this.getInstructor(orgId, id);
  }

  // ---- dashboard sign-in -----------------------------------------------------

  async createLogin(instructorId) {
    const token = sec.randomToken(32);
    await this.DB.batch([
      this.q('DELETE FROM logins WHERE expires_at < ?', now()),
      this.q('INSERT INTO logins (token_hash, instructor_id, expires_at) VALUES (?, ?, ?)', await sec.sha(token), instructorId, now() + LOGIN_TTL),
    ]);
    return token;
  }

  async instructorForLogin(token) {
    if (!token) return null;
    const r = await this.one(`SELECT i.* FROM logins l JOIN instructors i ON i.id = l.instructor_id
      WHERE l.token_hash = ? AND l.expires_at > ? AND i.disabled = 0`, await sec.sha(token), now());
    return r ? instructorRow(r) : null;
  }

  async endLogin(token) {
    if (token) await this.write('DELETE FROM logins WHERE token_hash = ?', await sec.sha(token));
  }

  // ---- invites -------------------------------------------------------------

  async createInvite(orgId, email, role) {
    email = String(email).trim().toLowerCase();
    if (!email.includes('@')) throw new StoreError('Enter a valid email address.');
    if (!['admin', 'instructor'].includes(role)) throw new StoreError('Role must be admin or instructor.');
    if (await this.one('SELECT 1 FROM instructors WHERE email = ?', email)) throw new StoreError('An account with that email already exists.');
    const token = sec.randomToken(24);
    await this.write('INSERT INTO invites (token_hash, org_id, email, role, expires_at) VALUES (?, ?, ?, ?, ?)',
      await sec.sha(token), orgId, email, role, now() + INVITE_TTL);
    return token;
  }

  async peekInvite(token) {
    return this.one(`SELECT v.email, v.role, o.name AS org_name FROM invites v JOIN orgs o ON o.id = v.org_id
      WHERE v.token_hash = ? AND v.used = 0 AND v.expires_at > ?`, await sec.sha(token), now());
  }

  async acceptInvite(token, name, password) {
    const hash = await sec.sha(token);
    const row = await this.one('SELECT * FROM invites WHERE token_hash = ? AND used = 0 AND expires_at > ?', hash, now());
    if (!row) throw new StoreError('This invite link has expired or was already used. Ask your admin for a new one.');
    const instructor = await this.createInstructor(row.org_id, row.email, name, row.role, password);
    await this.write('UPDATE invites SET used = 1 WHERE token_hash = ?', hash);
    return instructor;
  }

  // ---- headsets --------------------------------------------------------------

  async createPairingCode(orgId) {
    const code = sec.newPairingCode();
    const expires = now() + PAIRING_TTL;
    await this.DB.batch([
      this.q('DELETE FROM pairing_codes WHERE expires_at < ?', now()),
      this.q('INSERT INTO pairing_codes (code_hash, org_id, expires_at) VALUES (?, ?, ?)', await sec.sha(code), orgId, expires),
    ]);
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires_at: expires, expires_in: PAIRING_TTL };
  }

  // Trade a one-time code for a long-lived headset token; only its hash is kept.
  async redeemPairingCode(code, deviceName) {
    const hash = await sec.sha(sec.normalizePairingCode(code));
    // Claim the code atomically so two headsets can't both use it.
    const claimed = await this.write('UPDATE pairing_codes SET used = 1 WHERE code_hash = ? AND used = 0 AND expires_at > ?', hash, now());
    if (!claimed) throw new StoreError("That code isn't valid. Codes last ten minutes and work once; ask for a new one.");
    const row = await this.one('SELECT org_id FROM pairing_codes WHERE code_hash = ?', hash);
    const token = sec.randomToken(32);
    const device = { id: sec.newId(), org_id: row.org_id, name: (String(deviceName || '').trim() || 'Headset').slice(0, 60) };
    await this.write('INSERT INTO devices (id, org_id, name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
      device.id, device.org_id, device.name, await sec.sha(token), nowIso(), nowIso());
    return [device, token];
  }

  async deviceForToken(token) {
    if (!token) return null;
    const r = await this.one('SELECT * FROM devices WHERE token_hash = ? AND revoked = 0', await sec.sha(token));
    if (!r) return null;
    // Record when it was last heard from, at most once a minute.
    if (!r.last_seen_at || Date.parse(r.last_seen_at) < Date.now() - 60_000) {
      await this.write('UPDATE devices SET last_seen_at = ? WHERE id = ?', nowIso(), r.id);
    }
    return { id: r.id, org_id: r.org_id, name: r.name };
  }

  async listDevices(orgId) {
    return (await this.all(`SELECT * FROM devices WHERE org_id = ? AND revoked = 0 ${byNameNocase}`, orgId))
      .map((r) => ({ id: r.id, name: r.name, created_at: r.created_at, last_seen_at: r.last_seen_at }));
  }

  async revokeDevice(orgId, id) {
    return (await this.write('UPDATE devices SET revoked = 1 WHERE id = ? AND org_id = ? AND revoked = 0', id, orgId)) > 0;
  }

  async renameDevice(orgId, id, name) {
    name = String(name).trim().slice(0, 60);
    if (!name) throw new StoreError('Give the headset a name.');
    return (await this.write('UPDATE devices SET name = ? WHERE id = ? AND org_id = ? AND revoked = 0', name, id, orgId)) > 0;
  }

  // ---- learners --------------------------------------------------------------

  // Returns the learner with their PIN. The PIN is shown this once; only its hash is kept.
  async addLearner(orgId, name, cohort = '', isDemo = false) {
    name = String(name).trim().slice(0, 80);
    if (!name) throw new StoreError('A learner needs a name.');
    const pin = sec.newPin();
    const learner = { id: sec.newId(), name, cohort: String(cohort || '').trim().slice(0, 60), is_demo: Boolean(isDemo), created_at: nowIso() };
    await this.write('INSERT INTO learners (id, org_id, name, cohort, is_demo, pin_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      learner.id, orgId, learner.name, learner.cohort, isDemo ? 1 : 0, await sec.hashPin(this.needPepper(), pin), learner.created_at);
    return { ...learner, pin };
  }

  async resetPin(orgId, learnerId) {
    const pin = sec.newPin();
    const changed = await this.write('UPDATE learners SET pin_hash = ?, failed_pins = 0, locked_until = 0 WHERE id = ? AND org_id = ?',
      await sec.hashPin(this.needPepper(), pin), learnerId, orgId);
    if (!changed) throw new StoreError("That learner isn't on your roster.");
    return pin;
  }

  // Check a learner's PIN, with a lockout after repeated wrong tries.
  async verifyPin(orgId, learnerId, pin) {
    const row = await this.one('SELECT * FROM learners WHERE id = ? AND org_id = ?', learnerId, orgId);
    if (!row) return { ok: false, reason: 'unknown' };
    const t = now();
    if (row.locked_until > t) return { ok: false, reason: 'locked', retry_in: row.locked_until - t };
    if (await sec.checkPin(this.needPepper(), pin, row.pin_hash)) {
      await this.write('UPDATE learners SET failed_pins = 0 WHERE id = ?', learnerId);
      return { ok: true };
    }
    const failures = row.failed_pins + 1;
    if (failures >= PIN_MAX_FAILURES) {
      await this.write('UPDATE learners SET failed_pins = 0, locked_until = ? WHERE id = ?', t + PIN_LOCK_SECONDS, learnerId);
      return { ok: false, reason: 'locked', retry_in: PIN_LOCK_SECONDS };
    }
    await this.write('UPDATE learners SET failed_pins = ? WHERE id = ?', failures, learnerId);
    return { ok: false, reason: 'wrong', attempts_left: PIN_MAX_FAILURES - failures };
  }

  async getLearner(orgId, learnerId) {
    const r = await this.one('SELECT * FROM learners WHERE id = ? AND org_id = ?', learnerId, orgId);
    return r ? learnerRow(r) : null;
  }
  async listLearners(orgId) {
    return (await this.all('SELECT * FROM learners WHERE org_id = ? ORDER BY cohort, name COLLATE NOCASE', orgId)).map(learnerRow);
  }

  // Erase a learner and every run recorded for them.
  async deleteLearner(orgId, learnerId) {
    const [, , gone] = await this.DB.batch([
      this.q('DELETE FROM events WHERE org_id = ? AND session_id IN (SELECT id FROM sessions WHERE org_id = ? AND learner_id = ?)', orgId, orgId, learnerId),
      this.q('DELETE FROM sessions WHERE org_id = ? AND learner_id = ?', orgId, learnerId),
      this.q('DELETE FROM learners WHERE id = ? AND org_id = ?', learnerId, orgId),
      this.q('DELETE FROM signoffs WHERE org_id = ? AND learner_id = ?', orgId, learnerId),
    ]);
    return gone.meta.changes > 0;
  }

  async deleteDemoData(orgId) {
    const demo = 'SELECT id FROM learners WHERE org_id = ? AND is_demo = 1';
    const [, , gone] = await this.DB.batch([
      this.q(`DELETE FROM events WHERE org_id = ? AND session_id IN (SELECT id FROM sessions WHERE org_id = ? AND learner_id IN (${demo}))`, orgId, orgId, orgId),
      this.q(`DELETE FROM sessions WHERE org_id = ? AND learner_id IN (${demo})`, orgId, orgId),
      this.q(`DELETE FROM signoffs WHERE org_id = ? AND learner_id IN (${demo})`, orgId, orgId),
      this.q('DELETE FROM learners WHERE org_id = ? AND is_demo = 1', orgId),
    ]);
    return gone.meta.changes;
  }

  // ---- sign-offs -------------------------------------------------------------

  async listSignoffs(orgId, learnerId = null) {
    return learnerId
      ? this.all('SELECT * FROM signoffs WHERE org_id = ? AND learner_id = ?', orgId, learnerId)
      : this.all('SELECT * FROM signoffs WHERE org_id = ?', orgId);
  }

  async signOff(orgId, learnerId, station, who, note, level) {
    await this.write(`INSERT INTO signoffs (org_id, learner_id, station, instructor_id, instructor, note, level_at_signoff, signed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, station) DO UPDATE SET instructor_id = excluded.instructor_id, instructor = excluded.instructor,
        note = excluded.note, level_at_signoff = excluded.level_at_signoff, signed_at = excluded.signed_at`,
    orgId, learnerId, station, who.id, who.name, note, level, nowIso());
  }

  removeSignoff(orgId, learnerId, station) {
    return this.write('DELETE FROM signoffs WHERE org_id = ? AND learner_id = ? AND station = ?', orgId, learnerId, station);
  }

  // ---- runs ------------------------------------------------------------------

  // Insert or replace one run. The score of record is computed here, whatever
  // the headset showed. Re-uploading the same run id replaces it, so a retry
  // after a dropped connection can't create duplicates.
  async saveSession(orgId, deviceId, record, rubric = null, identity = 'verified', { learner = null, readBack = true } = {}) {
    learner = learner || (record.learner_id ? await this.getLearner(orgId, record.learner_id) : null);
    if (!learner) throw new StoreError("That learner isn't on this school's roster.");

    const events = record.events || [];
    const result = scoring.scoreSession(record, rubric);
    const detail = {
      result,
      instruments_seen: record.instruments_seen || [],
      app_version: record.app_version || '',
      detection_mode: record.detection_mode || '',
    };
    const rows = events.map((e) => ({
      at: e.at || record.started_at, kind: e.kind || 'info', station: e.station ?? null, message: String(e.message || '').slice(0, 300),
    }));
    await this.DB.batch([
      this.q('DELETE FROM events WHERE org_id = ? AND session_id = ?', orgId, record.id),
      this.q('DELETE FROM sessions WHERE org_id = ? AND id = ?', orgId, record.id),
      this.q(`INSERT INTO sessions (org_id, id, learner_id, learner_name, device_id, identity, role, mode, headset,
          started_at, ended_at, duration_s, completed, stations_completed, contamination_count, score,
          verdict, detail, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        orgId, record.id, learner.id, learner.name, deviceId, identity,
        record.role || 'Trainee', record.mode || 'assessed', record.headset || '',
        record.started_at, record.ended_at, Math.trunc(record.duration_s || 0),
        record.completed ? 1 : 0, Math.trunc(record.stations_completed || 0),
        events.filter((e) => e.kind === 'contamination').length,
        result.score, result.verdict, JSON.stringify(detail), nowIso()),
      // All events in one statement (the free plan limits queries per request).
      this.q(`INSERT INTO events (org_id, session_id, at, kind, station, message)
          SELECT ?, ?, json_extract(value, '$.at'), json_extract(value, '$.kind'), json_extract(value, '$.station'), json_extract(value, '$.message')
          FROM json_each(?) ORDER BY key`, orgId, record.id, JSON.stringify(rows)),
    ]);
    return readBack ? this.getSession(orgId, record.id) : null;
  }

  async getSession(orgId, sessionId) {
    const [row, events] = await this.DB.batch([
      this.q('SELECT * FROM sessions WHERE org_id = ? AND id = ?', orgId, sessionId),
      this.q('SELECT at, kind, station, message FROM events WHERE org_id = ? AND session_id = ? ORDER BY seq', orgId, sessionId),
    ]);
    if (!row.results.length) return null;
    return { ...sessionRow(row.results[0]), events: events.results };
  }

  async listSessions(orgId, learnerId = null, limit = 500) {
    const rows = learnerId
      ? await this.all('SELECT * FROM sessions WHERE org_id = ? AND learner_id = ? ORDER BY started_at DESC LIMIT ?', orgId, learnerId, limit)
      : await this.all('SELECT * FROM sessions WHERE org_id = ? ORDER BY started_at DESC LIMIT ?', orgId, limit);
    return rows.map(sessionRow);
  }

  // Every run for one learner with its events, in two queries.
  async learnerRecord(orgId, learnerId) {
    const [runs, events] = await this.DB.batch([
      this.q('SELECT * FROM sessions WHERE org_id = ? AND learner_id = ? ORDER BY started_at DESC', orgId, learnerId),
      this.q(`SELECT session_id, at, kind, station, message FROM events WHERE org_id = ? AND session_id IN
          (SELECT id FROM sessions WHERE org_id = ? AND learner_id = ?) ORDER BY seq`, orgId, orgId, learnerId),
    ]);
    return runs.results.map((r) => ({
      ...sessionRow(r),
      events: events.results.filter((e) => e.session_id === r.id).map(({ session_id, ...e }) => e),
    }));
  }

  async deleteSession(orgId, sessionId) {
    const [, gone] = await this.DB.batch([
      this.q('DELETE FROM events WHERE org_id = ? AND session_id = ?', orgId, sessionId),
      this.q('DELETE FROM sessions WHERE org_id = ? AND id = ?', orgId, sessionId),
    ]);
    return gone.meta.changes > 0;
  }

  // Retention: remove runs that ended more than `days` ago, in every organization.
  async purgeOlderThan(days) {
    // Same text format runs are stored in (see utcStamp in index.js).
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const [, gone] = await this.DB.batch([
      this.q('DELETE FROM events WHERE (org_id, session_id) IN (SELECT org_id, id FROM sessions WHERE ended_at < ?)', cutoff),
      this.q('DELETE FROM sessions WHERE ended_at < ?', cutoff),
    ]);
    return gone.meta.changes;
  }

  // ---- protocol ----------------------------------------------------------------

  async getProtocol(orgId) {
    const r = await this.one('SELECT * FROM protocols WHERE org_id = ?', orgId);
    if (!r) return null;
    return { ...JSON.parse(r.body), version: r.version, updated_at: r.updated_at, updated_by: r.updated_by, is_standard: false };
  }

  async saveProtocol(orgId, body, updatedBy) {
    const current = await this.getProtocol(orgId);
    const version = (current ? current.version : 1) + 1;
    await this.write(`INSERT INTO protocols (org_id, body, version, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(org_id) DO UPDATE SET body = excluded.body, version = excluded.version,
        updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    orgId, JSON.stringify(body), version, nowIso(), updatedBy);
  }

  deleteProtocol(orgId) { return this.write('DELETE FROM protocols WHERE org_id = ?', orgId); }

  // ---- audit -------------------------------------------------------------------

  audit(orgId, actor, action, detail = '') {
    return this.write('INSERT INTO audit (org_id, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)',
      orgId, nowIso(), String(actor).slice(0, 200), String(action).slice(0, 80), String(detail).slice(0, 300));
  }
  listAudit(orgId, limit = 200) {
    return this.all('SELECT at, actor, action, detail FROM audit WHERE org_id = ? ORDER BY seq DESC LIMIT ?', orgId, limit);
  }

  // ---- roll-ups for the instructor dashboard -----------------------------------

  async overview(orgId) {
    const [learners, sessionsAll, devices, team, protocol] = await Promise.all([
      this.listLearners(orgId), this.listSessions(orgId, null, 5000), this.listDevices(orgId),
      this.listInstructors(orgId), this.getProtocol(orgId),
    ]);
    const signoffs = await this.listSignoffs(orgId);
    const signedBy = {};
    for (const so of signoffs) (signedBy[so.learner_id] ||= {})[so.station] = so;
    const sessions = sessionsAll.filter((s) => s.mode === 'assessed');
    const byLearner = {};
    for (const s of sessions) if (s.learner_id) (byLearner[s.learner_id] ||= []).push(s);

    const roster = learners.map((learner) => {
      const runs = (byLearner[learner.id] || []).sort((a, b) => (a.started_at < b.started_at ? -1 : a.started_at > b.started_at ? 1 : 0));
      const latest = runs.at(-1) || null;
      const completedScores = runs.filter((r) => r.completed).map((r) => r.score);
      return {
        ...learner,
        runs: runs.length,
        last_run_at: latest ? latest.started_at : null,
        latest_score: latest ? latest.score : null,
        latest_verdict: latest ? latest.verdict : null,
        latest_verdict_label: latest ? latest.verdict_label : 'No runs yet',
        best_score: completedScores.length ? Math.max(...completedScores) : null,
        first_score: completedScores.length ? completedScores[0] : null,
        average_score: completedScores.length ? Math.round(completedScores.reduce((x, y) => x + y, 0) / completedScores.length) : null,
        completed_runs: completedScores.length,
        scores: runs.map((r) => r.score).slice(-12),
        competent: runs.some((r) => r.verdict === scoring.VERDICT_COMPETENT && r.identity === 'verified'),
        unconfirmed_runs: runs.filter((r) => r.identity !== 'verified').length,
        skills: scoring.stationSkills(runs).map((k) => ({ ...k, signoff: signoffView(signedBy[learner.id]?.[k.station]) })),
        signed_off: Object.keys(signedBy[learner.id] || {}).length,
      };
    });

    // Which station trips people up most: the first thing to re-teach.
    const trouble = Object.fromEntries(scoring.STATIONS.map((k) => [k, 0]));
    for (const s of sessions) {
      for (const st of s.result.stations || []) {
        trouble[st.station] += st.contamination + st.send_back + st.count_mismatch + st.redo;
      }
    }
    let hardest = null;
    for (const k of scoring.STATIONS) if (trouble[k] && (hardest === null || trouble[k] > trouble[hardest])) hardest = k;

    const completed = sessions.filter((s) => s.completed);
    const realLearners = new Set(learners.filter((l) => !l.is_demo).map((l) => l.id));
    return {
      learners: learners.length,
      learners_with_runs: roster.filter((r) => r.runs).length,
      learners_competent: roster.filter((r) => r.competent).length,
      sessions: sessions.length,
      sessions_completed: completed.length,
      average_score: completed.length ? Math.round(completed.reduce((a, s) => a + s.score, 0) / completed.length) : null,
      contamination_events: sessions.reduce((a, s) => a + s.contamination_count, 0),
      station_trouble: scoring.STATIONS.map((k) => ({ station: k, title: scoring.STATION_TITLES[k], issues: trouble[k] })),
      hardest_station: hardest ? scoring.STATION_TITLES[hardest] : null,
      roster,
      has_demo_data: learners.some((l) => l.is_demo),
      headsets: devices.length,
      // For the admin's "get your class ready" checklist.
      setup: {
        team: team.filter((m) => !m.disabled).length,
        learners: learners.filter((l) => !l.is_demo).length,
        headsets: devices.length,
        protocol_customized: Boolean(protocol),
        first_run: sessions.some((s) => s.learner_id && realLearners.has(s.learner_id)),
      },
    };
  }

  // ---- per-headset workflow state -------------------------------------------------

  async getWorkflow(key) {
    const r = await this.one('SELECT body FROM workflows WHERE key = ?', key);
    return r ? JSON.parse(r.body) : null;
  }
  saveWorkflow(key, body) {
    return this.write(`INSERT INTO workflows (key, body, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`, key, JSON.stringify(body), now());
  }

  // ---- housekeeping (daily cron) -----------------------------------------------------

  async housekeeping(retentionDays) {
    const t = now();
    await this.DB.batch([
      this.q('DELETE FROM logins WHERE expires_at < ?', t),
      this.q('DELETE FROM pairing_codes WHERE expires_at < ?', t),
      this.q('DELETE FROM invites WHERE expires_at < ?', t),
      this.q('DELETE FROM rate_hits WHERE at < ?', t - 3600),
      this.q('DELETE FROM workflows WHERE updated_at < ?', t - 2 * 86400),
    ]);
    return retentionDays ? this.purgeOlderThan(retentionDays) : 0;
  }
}
