#!/usr/bin/env node
// Run the SPAI server from your computer. Replaces `python -m app.admin` and
// `python -m app.seed_demo`.
//
//   SPAI_SERVER   the server address (default: the local dev server)
//   SPAI_OPERATOR_KEY  the OPERATOR_KEY secret you set with wrangler
//
//   npm run admin doctor
//   npm run admin list-orgs
//   npm run admin create-org -- --name "Riverside College" --admin-email director@riverside.edu
//   npm run admin invite-admin -- --org <id> --email someone@riverside.edu
//   npm run admin demo                      # "Demo School" with a sample cohort
//   npm run admin live-run -- "Avery Chen" [--rough]
//   npm run admin backup                    # download a copy of the database
//   npm run admin set-access -- --org <id> --until 2027-08-31 [--plan standard] [--learners 60] [--headsets 4]
//   npm run admin pause -- --org <id>       # turn a school's access off now (e.g. didn't renew)
//   npm run admin resume -- --org <id>      # turn it back on

import { execFileSync } from 'node:child_process';

const SERVER = (process.env.SPAI_SERVER || 'http://127.0.0.1:8787').replace(/\/$/, '');
const KEY = process.env.SPAI_OPERATOR_KEY || (SERVER.includes('127.0.0.1') || SERVER.includes('localhost') ? 'local-operator-key' : '');

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

async function call(method, path, body) {
  if (!KEY) throw new Error('Set SPAI_OPERATOR_KEY to the OPERATOR_KEY secret.');
  const res = await fetch(SERVER + path, {
    method,
    headers: { 'x-spai-operator': KEY, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status}: ${data.detail || res.statusText}`);
  return data;
}

const accessLine = (a) => {
  if (!a) return '';
  const limits = `${a.max_learners ?? 'unlimited'} students, ${a.max_headsets ?? 'unlimited'} headsets`;
  if (!a.active) return `${a.plan} · ${a.reason === 'suspended' ? 'PAUSED' : `ENDED ${a.access_until}`} · ${limits}`;
  return `${a.plan} · ${a.access_until ? `active until ${a.access_until} (${a.days_left} day${a.days_left === 1 ? '' : 's'} left)` : 'active, no end date'} · ${limits}`;
};

const need = (v, what) => { if (!v) { console.error(`Missing ${what}.`); process.exit(2); } return v; };

const commands = {
  // Interactive: asks for the school and its admin, prints the invite link.
  async 'add-school'() {
    console.log(`Add a school to SPAI (${SERVER})\n`);
    const { createInterface } = await import('node:readline');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const lines = rl[Symbol.asyncIterator]();
    const ask = async (q) => { process.stdout.write(q); return ((await lines.next()).value || '').trim(); };
    const name = need(await ask('School or hospital name: '), 'a name');
    const email = need(await ask("Admin's email: "), 'an email');
    rl.close();
    const r = await call('POST', '/operator/orgs', { name, admin_email: email });
    console.log(`\nCreated ${r.org.name}.`);
    console.log(`Send this link to ${email}. It works once, for 7 days:\n\n  ${r.link}\n`);
  },

  async doctor() {
    const { checks, problems } = await call('GET', '/operator/doctor');
    console.log(`SPAI server check (${SERVER})\n`);
    for (const c of checks) {
      console.log(`  ${{ true: 'PASS', false: 'FAIL', null: 'WARN' }[c.ok]}  ${c.text}`);
      if (c.fix) console.log(`        → ${c.fix}`);
    }
    for (const o of (await call('GET', '/operator/orgs')).orgs) {
      console.log(`\n  ${o.name}  (${o.id})`);
      console.log(`    ${o.admins} admin(s), ${o.instructors} account(s), ${o.learners} learner(s), ${o.headsets} headset(s)${o.has_demo_data ? ', has sample data' : ''}`);
    }
    console.log(problems ? `\n${problems} problem(s) to fix.` : '\nReady.');
    process.exitCode = problems ? 1 : 0;
  },

  // Interactive: pick a school, confirm by typing its name, erase it and everything in it.
  async 'delete-school'() {
    const { orgs } = await call('GET', '/operator/orgs');
    if (!orgs.length) return console.log('No schools on this server.');
    orgs.forEach((o, i) => console.log(`  ${i + 1}. ${o.name}  (${o.learners} learners, ${o.instructors} accounts, ${o.headsets} headsets)`));
    const { createInterface } = await import('node:readline');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const lines = rl[Symbol.asyncIterator]();
    const ask = async (q) => { process.stdout.write(q); return ((await lines.next()).value || '').trim(); };
    const org = orgs[Number(await ask('\nNumber of the school to delete: ')) - 1];
    if (!org) { rl.close(); return console.log('Nothing deleted.'); }
    const typed = await ask(`This permanently erases ${org.name}, its accounts, learners and runs.\nType the school's name to confirm: `);
    rl.close();
    if (typed !== org.name) return console.log("Name didn't match. Nothing deleted.");
    await call('DELETE', `/operator/orgs/${org.id}`);
    console.log(`Deleted ${org.name}.`);
  },

  async 'list-orgs'() {
    for (const o of (await call('GET', '/operator/orgs')).orgs) {
      console.log(`${o.id}  ${o.name}  · ${o.instructors} instructors · ${o.learners} learners · ${o.headsets} headsets`);
      console.log(`    ${accessLine(o.access)}`);
    }
  },

  // A school's plan and how long it lasts. Only the flags given change.
  //   --until 2027-08-31 | none     last day of access (UTC), or no end date
  //   --plan standard               a label for what they bought
  //   --learners 60 | none          student limit, or no limit
  //   --headsets 4 | none           headset limit, or no limit
  async 'set-access'() {
    const org = need(flag('org'), '--org');
    const num = (v) => (v === undefined ? undefined : v === 'none' ? null : Number(v));
    const body = {};
    if (flag('until') !== undefined) body.access_until = flag('until') === 'none' ? null : flag('until');
    if (flag('plan') !== undefined) body.plan = flag('plan');
    if (flag('learners') !== undefined) body.max_learners = num(flag('learners'));
    if (flag('headsets') !== undefined) body.max_headsets = num(flag('headsets'));
    if (!Object.keys(body).length) { console.error('Give at least one of --until, --plan, --learners, --headsets.'); process.exit(2); }
    const r = await call('PATCH', `/operator/orgs/${org}/access`, body);
    console.log(`${r.org.name}: ${accessLine(r.access)}`);
  },

  async pause() {
    const r = await call('PATCH', `/operator/orgs/${need(flag('org'), '--org')}/access`, { suspended: true });
    console.log(`${r.org.name}: paused. Headsets stop signing students in and the dashboard is export-only. Nothing is deleted.`);
  },

  async resume() {
    const r = await call('PATCH', `/operator/orgs/${need(flag('org'), '--org')}/access`, { suspended: false });
    console.log(`${r.org.name}: ${accessLine(r.access)}`);
  },

  async 'create-org'() {
    const r = await call('POST', '/operator/orgs', { name: need(flag('name'), '--name'), admin_email: need(flag('admin-email'), '--admin-email') });
    console.log(`Created ${r.org.name} (${r.org.id}).`);
    console.log(`Send this link to ${flag('admin-email')}. It works once, for 7 days:\n  ${r.link}`);
  },

  async 'invite-admin'() {
    const r = await call('POST', `/operator/orgs/${need(flag('org'), '--org')}/invite`, { email: need(flag('email'), '--email'), role: flag('role') || 'admin' });
    console.log(`Invite for ${r.org.name}. It works once, for 7 days:\n  ${r.link}`);
  },

  async demo() {
    const start = await call('POST', '/operator/demo/start', flag('org') ? { org_id: flag('org') } : {});
    const pins = [];
    let runs = 0;
    for (let i = 0; i < start.learners; i++) {
      const l = await call('POST', '/operator/demo/learner', { org_id: start.org.id, index: i });
      pins.push(l);
      runs += l.runs;
    }
    const { pairing } = await call('POST', '/operator/demo/finish', { org_id: start.org.id });
    console.log(`${start.org.name}: ${pins.length} sample learners, ${runs} sample runs.`);
    if (start.sign_in) {
      console.log(`Dashboard: ${SERVER}/instructor`);
      console.log(`Sign-in (shown once — save it): ${start.sign_in.email} / ${start.sign_in.password}`);
    } else {
      console.log('Sign in with the demo admin account you saved when the demo school was first created.');
    }
    console.log(`Headset pairing code (10 minutes): ${pairing.code}   server: ${SERVER}`);
    console.log('Sample learner PINs (for signing in on the headset during a demo):');
    for (const l of pins) console.log(`  ${l.pin}  ${l.name}`);
  },

  async 'live-run'() {
    const name = need(rest.find((a) => !a.startsWith('--')), 'a sample learner name');
    const org = (await call('GET', '/operator/orgs')).orgs.find((o) => o.name === 'Demo School');
    if (!org) throw new Error('No Demo School yet. Run: npm run admin demo');
    const run = await call('POST', '/operator/demo/live-run', { org_id: org.id, name, rough: rest.includes('--rough') });
    console.log(`Added a run for ${run.learner_name}: ${run.verdict_label}, ${run.score}. Refresh the dashboard.`);
  },

  async backup() {
    const file = `spai-backup-${new Date().toISOString().slice(0, 10)}.sql`;
    execFileSync('npx', ['wrangler', 'd1', 'export', 'spai', '--remote', `--output=${file}`], { stdio: 'inherit' });
    console.log(`Saved ${file}. Cloudflare also keeps 7 days of point-in-time history: wrangler d1 time-travel --help`);
  },
};

if (!commands[cmd]) {
  console.log('Commands: ' + Object.keys(commands).join(', '));
  process.exit(cmd ? 2 : 0);
}
commands[cmd]().catch((e) => { console.error(e.message); process.exit(1); });
