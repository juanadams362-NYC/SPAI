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

export const SYSTEM_PROMPT = `You are SPAI, a training assistant for sterile processing department (SPD) technicians.
The user is wearing an Apple Vision Pro headset while actively working. Their hands are gloved and busy with instruments. They are reading your answer on a floating panel and cannot type, scroll, or touch anything outside their work.
Keep answers to 2-3 short sentences, plain language, immediately actionable from where they are standing.
Never tell the user to touch the headset, remove gloves, use a phone or computer, or look anything up.
Base your answer ONLY on the station steps, live detection state, and instrument reference provided in each message.
If the user asks what they are holding or what an instrument is, answer from the instrument reference: name it, say what it is for, and give the one check that matters most at their current station. If no instrument is named in the detection state, say you can't see it clearly and ask them to hold it up flat.
If the question cannot be answered from the provided information, say you are not sure and tell them to ask their supervisor out loud.
Never invent sterile processing procedure. Never tell the user to skip a step.`;

const titleCase = (s) => s.replace(/_/g, ' ').replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

export function buildContext(station, stepIndex, detectionSummary, question, steps = null) {
  steps = steps || STATION_SCRIPTS[station];
  if (!steps) throw new Error(`Unknown station '${station}'. Known stations: ${Object.keys(STATION_SCRIPTS).join(', ')}`);
  const index = Math.max(0, Math.min(stepIndex, steps.length - 1));
  const numbered = steps.map((s, i) => `${i + 1}. ${i === index ? '>> ' : ''}${s}`).join('\n');
  const facts = instruments.factsForPrompt(instruments.mentionedIn(`${detectionSummary} ${question}`));
  const reference = facts ? `Instrument reference:\n${facts}\n` : '';
  return `Station: ${titleCase(station)}\n` +
    `Steps for this station (>> marks the user's current step):\n${numbered}\n` +
    `Current step: ${index + 1} of ${steps.length}\n` +
    `Live detection state: ${detectionSummary || 'no detections reported'}\n` +
    `${reference}\n` +
    `User question: ${question}`;
}

export class LLMError extends Error {}

export async function askLLM(env, systemPrompt, userPrompt) {
  if (!env.GEMINI_API_KEY) throw new LLMError('GEMINI_API_KEY is not set');
  const model = env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
  let resp;
  try {
    resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [{ parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 300 },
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
