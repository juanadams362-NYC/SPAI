// A school's access: its plan, when it ends, and whether it's switched off.
// The operator (Juan) sets these with `npm run admin set-access`; nothing a
// school does can change them.
//
// When access ends, nothing is deleted. Headsets stop signing students in and
// keep finished runs on the headset; the dashboard still lets the school sign
// in, export its records and delete them, but not add or change anything.
// Renewing (a new end date) turns everything back on, and the headsets send
// the runs they kept.

const DAY = 86_400_000;

// Today's date in UTC, YYYY-MM-DD.
export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export function accessOf(org, now = Date.now()) {
  if (!org) return { active: false, reason: 'missing' };
  const until = org.access_until || null;
  const info = {
    plan: org.plan || 'pilot',
    access_until: until,
    max_learners: org.max_learners ?? null,
    max_headsets: org.max_headsets ?? null,
  };
  if (org.suspended) return { ...info, active: false, reason: 'suspended' };
  if (until && today(now) > until) return { ...info, active: false, reason: 'expired' };
  // Whole days left, counting today, so the last day reads "1 day left".
  const daysLeft = until ? Math.floor((Date.parse(until + 'T00:00:00Z') - Date.parse(today(now) + 'T00:00:00Z')) / DAY) + 1 : null;
  return { ...info, active: true, reason: null, days_left: daysLeft };
}

export function endedMessage(access) {
  return access.reason === 'suspended'
    ? "Your school's SPAI access is paused. Your records are safe. Contact SPAI to turn it back on."
    : `Your school's SPAI access ended on ${access.access_until}. Your records are safe. Contact SPAI to renew.`;
}

// A valid calendar date, YYYY-MM-DD, or null to clear it.
export function parseDate(v) {
  if (v === null || v === '' || v === 'none') return null;
  const t = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(v + 'T00:00:00Z') : NaN;
  if (Number.isNaN(t) || today(t) !== v) {
    throw new Error('Dates are YYYY-MM-DD, like 2027-08-31.');
  }
  return v;
}
