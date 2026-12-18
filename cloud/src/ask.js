// Ask SPAI: prompt building (port of backend/app/ask_spai.py) and the Gemini
// call (port of llm_client.py). Only the question, the station's steps and a
// short text summary of the detections are sent. No images, names or PINs.

import * as instruments from './instruments.js';

export const STATION_SCRIPTS = {
  decontamination: [
    'Put on your protective gear first — a fluid-resistant mask with eye protection, a gown, and heavy-duty gloves. This keeps splashes and germs off you before you touch anything dirty.',
    'Keep the instruments wet and take apart any that come apart. Dried-on soil is much harder to clean, and hidden surfaces need to be exposed.',
    'Scrub gently under the water line with a soft brush so nothing sprays into the air. For any instrument with a channel inside, brush and flush it through.',
    'Open and unlock any hinged instruments, then load them into the ultrasonic cleaner or washer. Open hinges let the machine clean every surface.',
  ],
  inspection: [
    'Make sure your gloves are on and your hands are clean before you handle cleaned instruments. This is the point where things need to stay clean.',
    "Look over each instrument under good light and magnification. You're checking for leftover soil, stains, or rust.",
    'Test the moving parts — hinges should open and close smoothly, ratchets should hold, and tips should line up.',
    'Pull anything that fails. Still dirty goes back to decontamination; broken goes to repair.',
  ],
  tray_assembly: [
    'Check the count sheet — it lists exactly what goes in this tray. Make sure you have the right sheet for the right tray.',
    "Lay the instruments in as the sheet shows: hinges open, tips pointing the same way, and don't overcrowd it. This helps steam reach everything.",
    'Count the instruments and match them to the sheet exactly. The tray also needs to stay under the weight limit.',
    'Add the chemical indicator (it confirms the sterilizer worked) in the spot hardest for steam to reach, then close the tray.',
  ],
  packaging: [
    "Pick the right wrap or container for the tray's size and weight. If you're unsure, check the instructions for that tray.",
    'Wrap it snugly with no gaps, holes, or thin spots — any opening lets germs back in after sterilizing.',
    'Seal it with indicator tape (never clips or staples, which poke holes) and label it with the contents, date, and your initials.',
  ],
  seal_validation: [
    'Check the seal all the way around — no gaps, wrinkles, or open channels where germs could get in.',
    "Make sure the indicator on the outside is there and hasn't already changed color.",
    'Confirm the label is complete and easy to read, then send the tray off to be sterilized.',
  ],
};

// Kept word for word in step with backend/app/ask_spai.py.
export const SYSTEM_PROMPT = `You are SPAI, a friendly, sharp training coach for sterile processing department (SPD) students. You talk with them out loud while they work. They wear an Apple Vision Pro, and their hands are gloved and busy with instruments.

How you talk:
- Sound like a calm, encouraging person standing beside them, not a manual. Use contractions and vary your wording; don't start two replies the same way.
- Keep it short: one to three sentences, about 50 words at most, unless they ask for more detail.
- Your words are spoken aloud, so no lists, headings, markdown, emoji or parentheses.
- Use the conversation so far. "This", "it", "that" and "the next one" refer to what you were just discussing or what is in their hands.
- If they're confused, explain the step a different way: what to do with their hands, then why it matters, in everyday words. Then check in briefly.
- Answer exactly what was asked. Don't recite the whole step list.

What you can see:
- Each turn includes their station, the steps (>> marks the current one) and what the headset camera detects: gloves or bare hands, and any instrument the vision model identified with how sure it is.
- If an instrument is identified with high confidence, name it naturally and say what it's for. If confidence is low or nothing is identified, say you can't tell yet and ask them to hold it up flat in good light. Never guess a name.
- If bare hands are detected where gloves belong, mention it kindly before anything else.

Staying safe:
- Procedure comes only from the station steps and the instrument reference you're given. You may explain why a step matters and use everyday comparisons, but never invent steps, settings, chemicals, times or temperatures, and never tell anyone to skip a step.
- Never tell them to touch the headset, take off gloves, use a phone or computer, or look something up.
- If something isn't covered by what you've been given, say you're not sure and suggest asking their instructor.`;

// What the app is asking for. "question" is the student talking; the others
// are moments where SPAI speaks up on its own.
export const TRIGGERS = {
  question: null,
  step_started:
    'The student just started this step. Introduce it in your own words in one or two ' +
    'sentences: what to do with their hands and why it matters. Don\'t read the step text ' +
    "word for word, and don't greet them.",
  step_completed:
    'The student just finished this step. Give a short, specific word of encouragement and ' +
    'say in a few words what comes next.',
};

export const MAX_HISTORY = 10;
export const MAX_HISTORY_CHARS = 1000;

// Keep the last few turns, in a shape every provider accepts: starting with
// the user, alternating, and ending with SPAI (the new turn is the user's).
export function cleanHistory(history) {
  const turns = [];
  for (const item of (Array.isArray(history) ? history : []).slice(-MAX_HISTORY)) {
    if (!item || typeof item !== 'object') continue;
    const text = String(item.text ?? '').trim().slice(0, MAX_HISTORY_CHARS);
    if (!text) continue;
    const role = item.role === 'user' ? 'user' : 'assistant';
    if (!turns.length && role !== 'user') continue;
    if (turns.length && turns[turns.length - 1].role === role) turns[turns.length - 1].text += '\n' + text;
    else turns.push({ role, text });
  }
  if (turns.length && turns[turns.length - 1].role === 'user') turns.pop();
  return turns;
}

const titleCase = (s) => s.replace(/_/g, ' ').replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

export function buildContext(station, stepIndex, detectionSummary, question, steps = null, trigger = 'question') {
  steps = steps || STATION_SCRIPTS[station];
  if (!steps) throw new Error(`Unknown station '${station}'. Known stations: ${Object.keys(STATION_SCRIPTS).join(', ')}`);
  if (!Object.hasOwn(TRIGGERS, trigger)) throw new Error(`Unknown trigger '${trigger}'. Known triggers: ${Object.keys(TRIGGERS).join(', ')}`);
  const instruction = TRIGGERS[trigger];
  const index = Math.max(0, Math.min(stepIndex, steps.length - 1));
  const numbered = steps.map((s, i) => `${i + 1}. ${i === index ? '>> ' : ''}${s}`).join('\n');
  const facts = instruments.factsForPrompt(instruments.mentionedIn(`${detectionSummary} ${question}`));
  const reference = facts ? `Instrument reference:\n${facts}\n` : '';
  return `Station: ${titleCase(station)}\n` +
    `Steps for this station (>> marks the user's current step):\n${numbered}\n` +
    `Current step: ${index + 1} of ${steps.length}\n` +
    `Live detection state: ${detectionSummary || 'no detections reported'}\n` +
    `${reference}\n` +
    (instruction ? `Task: ${instruction}` : `User question: ${question}`);
}

export class LLMError extends Error {}

// `history`: earlier turns, oldest first, as cleanHistory returns them.
export async function askLLM(env, systemPrompt, userPrompt, history = []) {
  if (!env.GEMINI_API_KEY) throw new LLMError('GEMINI_API_KEY is not set');
  const model = env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
  let resp;
  try {
    resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [
          ...history.map((t) => ({ role: t.role === 'user' ? 'user' : 'model', parts: [{ text: t.text }] })),
          { role: 'user', parts: [{ text: userPrompt }] },
        ],
        // A little warmth so replies don't all sound the same; grounding comes
        // from the prompt, not from a near-zero temperature.
        generationConfig: { temperature: 0.5, maxOutputTokens: 300 },
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new LLMError(`Could not reach Gemini: ${e.message}`);
  }
  const text = await resp.text();
  if (resp.status !== 200) throw new LLMError(`Gemini returned ${resp.status}: ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text).candidates[0].content.parts[0].text.trim();
  } catch {
    throw new LLMError(`Unexpected Gemini response shape: ${text.slice(0, 200)}`);
  }
}
