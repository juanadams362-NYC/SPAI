// Competency scoring. A line-for-line port of backend/app/scoring.py:
// every point lost is tied to a named event, so a student can be told
// exactly why they got the result they did. The app carries the same rubric
// (Competency.swift); the server's score is the one of record.

export const STATIONS = ['decontamination', 'inspection', 'tray_assembly', 'packaging', 'seal_validation'];

export const STATION_TITLES = {
  decontamination: 'Decontamination',
  inspection: 'Inspection',
  tray_assembly: 'Tray Assembly',
  packaging: 'Packaging',
  seal_validation: 'Seal Validation',
};

// Points lost per event. Editable per institution through the protocol.
export const DEFAULT_RUBRIC = {
  contamination_penalty: 20,
  send_back_penalty: 10,
  redo_penalty: 5,
  count_mismatch_penalty: 10,
  pass_score: 80,
  // A contamination event is a hard stop for competency however good the rest of the run was.
  max_contaminations_to_pass: 0,
};

export const VERDICT_COMPETENT = 'competent';
export const VERDICT_NEEDS_PRACTICE = 'needs_practice';
export const VERDICT_INCOMPLETE = 'incomplete';

export const VERDICT_LABELS = {
  competent: 'Competent',
  needs_practice: 'Needs practice',
  incomplete: 'Incomplete',
};

const count = (events, kind, station = null) =>
  events.filter((e) => e.kind === kind && (station === null || e.station === station)).length;

export function scoreSession(session, rubric = null) {
  const r = { ...DEFAULT_RUBRIC, ...(rubric || {}) };
  const events = session.events || [];

  const contaminations = count(events, 'contamination');
  const sendBacks = count(events, 'send_back');
  const redos = count(events, 'redo');
  const mismatches = count(events, 'count_mismatch');

  const deductions = [];
  if (contaminations) deductions.push({ reason: 'Contamination', count: contaminations, points: contaminations * r.contamination_penalty });
  if (sendBacks) deductions.push({ reason: 'Tray sent back', count: sendBacks, points: sendBacks * r.send_back_penalty });
  if (redos) deductions.push({ reason: 'Station redone', count: redos, points: redos * r.redo_penalty });
  if (mismatches) deductions.push({ reason: 'Count sheet mismatch', count: mismatches, points: mismatches * r.count_mismatch_penalty });

  const score = Math.max(0, 100 - deductions.reduce((sum, d) => sum + d.points, 0));
  const completed = Boolean(session.completed);

  let verdict;
  if (!completed) verdict = VERDICT_INCOMPLETE;
  else if (score >= r.pass_score && contaminations <= r.max_contaminations_to_pass) verdict = VERDICT_COMPETENT;
  else verdict = VERDICT_NEEDS_PRACTICE;

  const perStation = STATIONS.map((key) => {
    const issues = {
      contamination: count(events, 'contamination', key),
      send_back: count(events, 'send_back', key),
      redo: count(events, 'redo', key),
      count_mismatch: count(events, 'count_mismatch', key),
    };
    const done = count(events, 'station_complete', key) > 0;
    return {
      station: key,
      title: STATION_TITLES[key],
      completed: done,
      clean: done && !Object.values(issues).some(Boolean),
      ...issues,
      // Steps the camera couldn't confirm, so the student confirmed them by
      // hand. Costs no points (the headset can't always see), but a teacher
      // should know which parts of a "clean" station nobody verified.
      overrides: count(events, 'manual_override', key),
    };
  });

  return {
    score,
    verdict,
    verdict_label: VERDICT_LABELS[verdict],
    deductions,
    stations: perStation,
    coaching: coachingNotes(perStation, completed, session.stations_completed || 0),
  };
}

export function coachingNotes(perStation, completed, stationsCompleted) {
  const notes = [];
  for (const s of perStation) {
    if (s.contamination) {
      const times = s.contamination === 1 ? 'once' : `${s.contamination} times`;
      notes.push(`Bare hand detected ${times} at ${s.title}. Review glove checks before handling instruments there.`);
    }
    if (s.send_back) notes.push(`Tray was sent back from ${s.title}. Walk through what failed and how to catch it a station earlier.`);
    if (s.count_mismatch) notes.push(`Count sheet did not match at ${s.title}. Practise counting against the sheet before closing the tray.`);
    if (s.redo >= 2) notes.push(`${s.title} was restarted ${s.redo} times. The steps there may need another demonstration.`);
  }
  if (!completed) {
    const next = STATION_TITLES[STATIONS[Math.min(stationsCompleted, STATIONS.length - 1)]];
    notes.push(`Run ended before finishing. Stopped at ${next}.`);
  }
  if (!notes.length) notes.push('Clean run. Every station completed with no alerts.');
  return notes;
}

// ---- skills: what a learner can reliably do, station by station ----------------------
//
// A single score says how one run went. A teacher signing someone off needs
// to know which stations they do well *every time*. Each station gets one of:
//
//   mastered    the last two attempts were both clean
//   developing  at least one of the last three attempts was clean
//   needs_work  attempted, but none of the last three were clean
//   not_yet     never attempted
//
// Only runs whose PIN was confirmed count. An attempt is a run that
// finished the station or ran into trouble there.

export const SKILL_LEVELS = ['mastered', 'developing', 'needs_work', 'not_yet'];
export const SKILL_LABELS = { mastered: 'Mastered', developing: 'Developing', needs_work: 'Needs work', not_yet: 'Not yet' };

const attempted = (st) => st.completed || st.contamination || st.send_back || st.redo || st.count_mismatch;

// runs: oldest first, each with .identity and .result.stations.
export function stationSkills(runs) {
  const verified = runs.filter((r) => r.identity === 'verified' && r.result && Array.isArray(r.result.stations));
  return STATIONS.map((key) => {
    const attempts = verified
      .map((r) => r.result.stations.find((st) => st.station === key))
      .filter((st) => st && attempted(st));
    const lastThree = attempts.slice(-3);
    const lastTwo = attempts.slice(-2);
    let level = 'not_yet';
    if (lastTwo.length === 2 && lastTwo.every((st) => st.clean)) level = 'mastered';
    else if (lastThree.some((st) => st.clean)) level = 'developing';
    else if (attempts.length) level = 'needs_work';
    return { station: key, title: STATION_TITLES[key], level, label: SKILL_LABELS[level], attempts: attempts.length };
  });
}
