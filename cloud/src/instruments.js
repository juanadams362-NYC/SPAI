// Instrument knowledge base. Port of backend/app/instruments.py.
// The instrument model knows six instruments by name; this turns a label into
// something a trainee can use, and feeds Ask SPAI the facts it may answer from.
// (The "which instrument is held up?" rule lives on the headset now: this
// server doesn't run the models.)

export const GENERIC_LABEL = 'instrument';

const CATALOG = [
  {
    key: 'adson_dressing_forceps',
    name: 'Adson Dressing Forceps',
    category: 'Thumb forceps',
    summary: 'Fine-tipped thumb forceps for handling dressings and delicate tissue.',
    spoken: 'Adson dressing forceps. Fine-tipped thumb forceps for dressings and delicate tissue.',
    identify_by: 'Tweezer-style with a wide flat grip that narrows to fine, serrated tips. No teeth and no ratchet.',
    inspect: [
      'Tips meet evenly along their length and do not cross',
      'Serrations are clean with no trapped soil',
      'Spring tension returns the tips open',
    ],
    handling: 'Protect the fine tips — never stack heavy instruments on top.',
  },
  {
    key: 'babcock_tissue_forceps',
    name: 'Babcock Tissue Forceps',
    category: 'Grasping forceps',
    summary: 'Ratcheted forceps with rounded, open jaws for holding delicate tissue without crushing it.',
    spoken: 'Babcock tissue forceps. Rounded open jaws that hold delicate tissue without crushing it.',
    identify_by: 'Ring handles and a ratchet, with broad, flared, window-like (fenestrated) jaw tips that have no teeth.',
    inspect: [
      'Jaws meet evenly at the tips',
      'Box lock is clean and moves smoothly',
      'Ratchet holds on every tooth and releases cleanly',
    ],
    handling: 'Clean and sterilize unlocked and open so the box lock is exposed.',
  },
  {
    key: 'halsted_mosquito_forceps',
    name: 'Halsted Mosquito Forceps',
    category: 'Hemostat',
    summary: 'Small, fine hemostat for clamping small blood vessels.',
    spoken: 'Halsted mosquito forceps. A small, fine hemostat for clamping small vessels.',
    identify_by: 'The smallest ratcheted clamp in the set: ring handles with short, slim jaws serrated along their full length.',
    inspect: [
      'Tips align and close fully with no gap',
      'Ratchet holds on the first tooth',
      'Box lock is free of soil, cracks, and rust',
    ],
    handling: 'Open the ratchet before cleaning; string on a stringer with hinges open for assembly.',
  },
  {
    key: 'mayo_hegar_needle_holder',
    name: 'Mayo-Hegar Needle Holder',
    category: 'Needle holder',
    summary: 'Ratcheted needle holder with short, heavy jaws for driving suture needles.',
    spoken: 'Mayo-Hegar needle holder. Short, heavy jaws that grip a suture needle.',
    identify_by: 'Looks like a sturdy hemostat, but the jaws are shorter and thicker with a cross-hatched grip. Gold ring handles mean tungsten carbide jaw inserts.',
    inspect: [
      'Jaw surface is not worn smooth — a needle should not rotate when clamped',
      'No light shows between closed jaws',
      'Ratchet holds and box lock moves smoothly',
    ],
    handling: 'Check the jaw inserts for cracks or lifting before it goes in the tray.',
  },
  {
    key: 'operating_scissors',
    name: 'Operating Scissors',
    category: 'Scissors',
    summary: 'General-purpose scissors for cutting suture, dressings, and drapes.',
    spoken: 'Operating scissors. General-purpose scissors for suture and dressings.',
    identify_by: 'Straight or curved blades with ring handles and no ratchet. Tips may be sharp, blunt, or one of each.',
    inspect: [
      'Blades are free of nicks, burrs, and cracks',
      'Blades cut cleanly to the tip on test material',
      'Screw joint is tight and the action is smooth',
    ],
    handling: 'Keep blades open during cleaning and protect the tips in the tray.',
  },
  {
    key: 'scalpel_handle_3',
    name: 'Scalpel Handle No. 3',
    category: 'Scalpel handle',
    summary: 'Reusable knife handle that holds small blades — numbers 10, 11, 12, and 15.',
    spoken: 'Number 3 scalpel handle. It holds blades 10, 11, 12, and 15.',
    identify_by: 'A flat, slim metal handle with a narrow grooved tip where the blade slides on. No moving parts.',
    inspect: [
      'No blade is still attached',
      'Blade slot is clean, straight, and not bent or worn',
      'Grip grooves are free of soil',
    ],
    handling: 'Blades must be removed with a blade remover before decontamination — never by hand.',
  },
];

const BY_KEY = Object.fromEntries(CATALOG.map((i) => [i.key, i]));

const ALIASES = {
  adson_forceps: 'adson_dressing_forceps',
  babcock_forceps: 'babcock_tissue_forceps',
  mosquito_forceps: 'halsted_mosquito_forceps',
  halsted_mosquito: 'halsted_mosquito_forceps',
  needle_holder: 'mayo_hegar_needle_holder',
  mayo_hegar: 'mayo_hegar_needle_holder',
  scissors: 'operating_scissors',
  scalpel_handle: 'scalpel_handle_3',
  scalpel_handle_no_3: 'scalpel_handle_3',
  scalpel: 'scalpel_handle_3',
};

const normalize = (label) =>
  String(label).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export const allInstruments = () => CATALOG.map((i) => ({ ...i, inspect: [...i.inspect] }));

export function keyFor(label) {
  const key = normalize(label);
  return Object.hasOwn(ALIASES, key) ? ALIASES[key] : key;
}

export function lookup(label) {
  const key = keyFor(label);
  const info = Object.hasOwn(BY_KEY, key) ? BY_KEY[key] : null;
  return info ? { ...info, inspect: [...info.inspect] } : null;
}

export function factsForPrompt(labels) {
  const seen = [];
  for (const label of labels) {
    const info = lookup(label);
    if (info && !seen.some((s) => s.key === info.key)) seen.push(info);
  }
  return seen
    .map((info) => `- ${info.name} (${info.category}): ${info.summary} Recognise it by: ${info.identify_by} ` +
      `Inspection checks: ${info.inspect.join('; ')}. Handling: ${info.handling}`)
    .join('\n');
}

export function mentionedIn(text) {
  const haystack = normalize(text);
  return CATALOG.filter((i) => haystack.includes(normalize(i.name)) || haystack.includes(i.key)).map((i) => i.key);
}
