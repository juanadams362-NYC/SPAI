// The institution's protocol. Port of backend/app/protocol.py: the standard
// station scripts, strict validation of an edited protocol, and per-school
// storage. Validation is strict on purpose: this text is read aloud to
// students at a sink, so a half-saved protocol must never go live.

import * as instruments from './instruments.js';
import * as scoring from './scoring.js';

export const CONDITIONS = ['manual', 'gloves_on', 'instruments_present', 'tray_loaded', 'count_matches'];
const MAX_STEPS_PER_STATION = 10;
const MAX_INSTRUCTION_LENGTH = 400;

const step = (instruction, condition = 'manual', why = '') => ({ instruction, condition, why });

const STANDARD_STATIONS = [
  { key: 'decontamination', title: 'Decontamination', steps: [
    step('Put on your protective gear: a fluid-resistant mask with eye protection, a gown, and heavy-duty gloves.',
      'gloves_on', 'It keeps splashes and germs off you before you touch anything dirty.'),
    step('Keep the instruments wet and take apart any that come apart.',
      'instruments_present', 'Dried-on soil is much harder to clean, and hidden surfaces need to be exposed.'),
    step('Scrub gently under the water line with a soft brush. Brush and flush any instrument with a channel inside.',
      'manual', 'Scrubbing under water stops soil spraying into the air.'),
    step('Open and unlock any hinged instruments, then load them into the ultrasonic cleaner or washer.',
      'manual', 'Open hinges let the machine clean every surface.'),
  ] },
  { key: 'inspection', title: 'Inspection', steps: [
    step('Make sure your gloves are on and your hands are clean before you handle cleaned instruments.',
      'gloves_on', 'From here on, everything needs to stay clean.'),
    step('Look over each instrument under good light and magnification for leftover soil, stains, or rust.',
      'instruments_present', 'Anything left on an instrument survives sterilization.'),
    step('Test the moving parts: hinges open and close smoothly, ratchets hold, tips line up.',
      'manual', "An instrument that doesn't work is as much a failure as one that isn't clean."),
    step('Pull anything that fails. Still dirty goes back to decontamination; broken goes to repair.',
      'manual', 'A failed instrument must never reach the tray.'),
  ] },
  { key: 'tray_assembly', title: 'Tray Assembly', steps: [
    step('Check the count sheet. Make sure you have the right sheet for the right tray.',
      'manual', 'The sheet lists exactly what goes in this tray.'),
    step('Lay the instruments in as the sheet shows: hinges open, tips pointing the same way, not overcrowded.',
      'tray_loaded', 'This lets steam reach every surface.'),
    step('Count the instruments and match them to the sheet exactly.',
      'count_matches', 'A missing or extra instrument delays a surgery.'),
    step('Add the chemical indicator in the spot hardest for steam to reach, then close the tray.',
      'manual', 'It confirms the sterilizer reached the whole tray.'),
  ] },
  { key: 'packaging', title: 'Packaging', steps: [
    step("Pick the right wrap or container for the tray's size and weight.",
      'manual', 'The wrong packaging can tear or block steam.'),
    step('Wrap it snugly with no gaps, holes, or thin spots.',
      'manual', 'Any opening lets germs back in after sterilizing.'),
    step('Seal it with indicator tape and label it with the contents, date, and your initials.',
      'manual', 'Never use clips or staples, which poke holes.'),
  ] },
  { key: 'seal_validation', title: 'Seal Validation', steps: [
    step('Check the seal all the way around for gaps, wrinkles, or open channels.',
      'manual', 'A channel in the seal is a path for germs.'),
    step("Make sure the outside indicator is there and hasn't already changed color.",
      'manual', 'A changed indicator means the pack has already been through a cycle.'),
    step('Check that the label is complete and easy to read, then send the tray to be sterilized.',
      'manual', "The label is how the OR knows what it's opening."),
  ] },
];

export function standardProtocol() {
  return {
    name: 'SPAI standard protocol',
    version: 1,
    updated_at: null,
    is_standard: true,
    stations: structuredClone(STANDARD_STATIONS),
    count_sheets: [{
      id: 'basic_minor_set',
      name: 'Basic Minor Set',
      items: instruments.allInstruments().map((i) => ({ key: i.key, name: i.name, count: 1 })),
    }],
    rubric: { ...scoring.DEFAULT_RUBRIC },
  };
}

export class ProtocolError extends Error {}

// Python's int(): whole numbers and numeric strings only.
function toInt(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(n) || String(value ?? '').trim() === '') throw new ProtocolError(`'${value}' isn't a number.`);
  return Math.trunc(n);
}

export function validate(candidate) {
  if (!candidate || typeof candidate !== 'object') throw new ProtocolError('A protocol needs a list of stations.');
  const standard = standardProtocol();
  const stationsIn = candidate.stations;
  if (!Array.isArray(stationsIn)) throw new ProtocolError('A protocol needs a list of stations.');

  const byKey = {};
  for (const s of stationsIn) if (s && typeof s === 'object') byKey[s.key] = s;
  const stations = [];
  for (const base of standard.stations) {
    const given = byKey[base.key];
    if (!given) throw new ProtocolError(`The ${base.title} station is missing. All five stations are required.`);
    const stepsIn = given.steps;
    if (!Array.isArray(stepsIn) || !stepsIn.length) throw new ProtocolError(`${base.title} needs at least one step.`);
    if (stepsIn.length > MAX_STEPS_PER_STATION) throw new ProtocolError(`${base.title} has more than ${MAX_STEPS_PER_STATION} steps. Split or shorten them.`);
    const steps = stepsIn.map((raw, idx) => {
      const s = raw || {};
      const i = idx + 1;
      const text = String(s.instruction ?? '').trim();
      if (!text) throw new ProtocolError(`${base.title} step ${i} has no instruction.`);
      if (text.length > MAX_INSTRUCTION_LENGTH) {
        throw new ProtocolError(`${base.title} step ${i} is longer than ${MAX_INSTRUCTION_LENGTH} characters. It is read aloud, so keep it short.`);
      }
      const condition = s.condition || 'manual';
      if (!CONDITIONS.includes(condition)) throw new ProtocolError(`${base.title} step ${i} has an unknown check '${condition}'.`);
      return { instruction: text, condition, why: String(s.why ?? '').trim().slice(0, MAX_INSTRUCTION_LENGTH) };
    });
    stations.push({ key: base.key, title: base.title, steps });
  }

  const sheetsIn = Array.isArray(candidate.count_sheets) && candidate.count_sheets.length ? candidate.count_sheets : standard.count_sheets;
  const sheets = sheetsIn.map((sheet) => {
    const name = String(sheet?.name ?? '').trim();
    if (!name) throw new ProtocolError('Every count sheet needs a name.');
    const items = [];
    for (const item of sheet.items || []) {
      const info = instruments.lookup(String(item?.key ?? ''));
      if (!info) throw new ProtocolError(`Count sheet '${name}' lists an instrument SPAI can't recognise: ${item?.key}.`);
      const count = toInt(item.count ?? 0);
      if (count < 0 || count > 20) throw new ProtocolError(`Count sheet '${name}': ${info.name} needs a count from 0 to 20.`);
      if (count) items.push({ key: info.key, name: info.name, count });
    }
    if (!items.length) throw new ProtocolError(`Count sheet '${name}' is empty.`);
    const id = String(sheet.id ?? '').trim() || instruments.keyFor(name);
    return { id, name, items };
  });

  const rubric = { ...scoring.DEFAULT_RUBRIC };
  for (const [key, value] of Object.entries(candidate.rubric || {})) {
    if (Object.hasOwn(rubric, key)) {
      const n = toInt(value);
      if (n < 0 || n > 100) throw new ProtocolError(`Scoring value '${key}' must be between 0 and 100.`);
      rubric[key] = n;
    }
  }

  return {
    name: String(candidate.name || 'Custom protocol').trim().slice(0, 80),
    stations,
    count_sheets: sheets,
    rubric,
  };
}

// The protocol a school's headsets follow: its own if an admin edited it, the
// standard one otherwise. A stored protocol that no longer validates falls
// back to standard rather than leaving students with nothing to do.
export async function forOrg(db, orgId) {
  const saved = await db.getProtocol(orgId);
  if (!saved) return standardProtocol();
  try {
    return { ...validate(saved), version: saved.version, updated_at: saved.updated_at, is_standard: false };
  } catch {
    return standardProtocol();
  }
}

export async function saveForOrg(db, orgId, candidate, updatedBy) {
  const clean = validate(candidate);
  await db.saveProtocol(orgId, clean, updatedBy);
  return forOrg(db, orgId);
}

export async function resetForOrg(db, orgId) {
  await db.deleteProtocol(orgId);
  return standardProtocol();
}

export function stepsFor(protocol, station) {
  const s = protocol.stations.find((x) => x.key === station);
  return s ? s.steps.map((st) => st.instruction) : null;
}
