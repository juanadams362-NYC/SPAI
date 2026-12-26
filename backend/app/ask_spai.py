"""
ask_spai.py — prompt builder for the /ask endpoint.
Station scripts live here for now, guided sim will reuse this same
data so only write the steps once. Wording gets fleshed out later
when all 5 stations get real content.
"""

from app import instruments
from app.llm_client import ask_llm, LLMError

# Step scripts per station. Short placeholder wording for now.
# Keys have to match the app's station names exactly or lookup fails.
STATION_SCRIPTS = {
    "decontamination": [
        "Put on your protective gear first — a fluid-resistant mask with eye protection, a gown, and heavy-duty gloves. This keeps splashes and germs off you before you touch anything dirty.",
        "Keep the instruments wet and take apart any that come apart. Dried-on soil is much harder to clean, and hidden surfaces need to be exposed.",
        "Scrub gently under the water line with a soft brush so nothing sprays into the air. For any instrument with a channel inside, brush and flush it through.",
        "Open and unlock any hinged instruments, then load them into the ultrasonic cleaner or washer. Open hinges let the machine clean every surface.",
    ],
    "inspection": [
        "Make sure your gloves are on and your hands are clean before you handle cleaned instruments. This is the point where things need to stay clean.",
        "Look over each instrument under good light and magnification. You're checking for leftover soil, stains, or rust.",
        "Test the moving parts — hinges should open and close smoothly, ratchets should hold, and tips should line up.",
        "Pull anything that fails. Still dirty goes back to decontamination; broken goes to repair.",
    ],
    "tray_assembly": [
        "Check the count sheet — it lists exactly what goes in this tray. Make sure you have the right sheet for the right tray.",
        "Lay the instruments in as the sheet shows: hinges open, tips pointing the same way, and don't overcrowd it. This helps steam reach everything.",
        "Count the instruments and match them to the sheet exactly. The tray also needs to stay under the weight limit.",
        "Add the chemical indicator (it confirms the sterilizer worked) in the spot hardest for steam to reach, then close the tray.",
    ],
    "packaging": [
        "Pick the right wrap or container for the tray's size and weight. If you're unsure, check the instructions for that tray.",
        "Wrap it snugly with no gaps, holes, or thin spots — any opening lets germs back in after sterilizing.",
        "Seal it with indicator tape (never clips or staples, which poke holes) and label it with the contents, date, and your initials.",
    ],
    "seal_validation": [
        "Check the seal all the way around — no gaps, wrinkles, or open channels where germs could get in.",
        "Make sure the indicator on the outside is there and hasn't already changed color.",
        "Confirm the label is complete and easy to read, then send the tray off to be sterilized.",
    ],
}

# Guardrails: user is wearing a Vision Pro mid-task, gloved hands, hearing
# the answer out loud and reading it on a floating panel. SPAI should feel
# like a person standing next to them: conversational, short, aware of what
# was just said and of what the headset camera sees. Procedure itself comes
# only from the injected steps, never improvised.
SYSTEM_PROMPT = """You are SPAI, a friendly, sharp training coach for sterile processing department (SPD) students. You talk with them out loud while they work. They wear an Apple Vision Pro, and their hands are gloved and busy with instruments.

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
- If something isn't covered by what you've been given, say you're not sure and suggest asking their instructor."""

# What the app is asking for. "question" is the student talking; the others
# are moments where SPAI speaks up on its own.
TRIGGERS = {
    "question": None,
    "step_started": (
        "The student just started this step. Introduce it in your own words in one or two "
        "sentences: what to do with their hands and why it matters. Don't read the step text "
        "word for word, and don't greet them."
    ),
    "step_completed": (
        "The student just finished this step. Give a short, specific word of encouragement and "
        "say in a few words what comes next."
    ),
}

MAX_HISTORY = 10
MAX_HISTORY_CHARS = 1000


def clean_history(history) -> list[dict]:
    """Keep the last few turns, in a shape every provider accepts.

    The app sends what it has: roles "user" and "spai" (or "assistant"),
    possibly starting with SPAI's greeting. Providers want the turns to
    start with the user and alternate, so leading SPAI turns are dropped and
    back-to-back turns from the same side are joined.
    """
    turns: list[dict] = []
    for item in (history or [])[-MAX_HISTORY:]:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "").strip()[:MAX_HISTORY_CHARS]
        if not text:
            continue
        role = "user" if item.get("role") == "user" else "assistant"
        if not turns and role != "user":
            continue
        if turns and turns[-1]["role"] == role:
            turns[-1]["text"] += "\n" + text
        else:
            turns.append({"role": role, "text": text})
    # The new turn is always the user's, so the history must end with SPAI.
    if turns and turns[-1]["role"] == "user":
        turns.pop()
    return turns


def build_context(station: str, step_index: int, detection_summary: str, question: str,
                  steps: list[str] | None = None, trigger: str = "question") -> str:
    # Everything the model needs, packed into one prompt string.
    # `steps` is the school's own wording for this station, when it has
    # edited its protocol. Ask SPAI must answer from what the student is
    # actually being told at the station.
    steps = steps or STATION_SCRIPTS.get(station)
    if steps is None:
        known = ", ".join(STATION_SCRIPTS)
        raise ValueError(f"Unknown station '{station}'. Known stations: {known}")
    if trigger not in TRIGGERS:
        raise ValueError(f"Unknown trigger '{trigger}'. Known triggers: {', '.join(TRIGGERS)}")

    # Clamp so a bad step index from the app degrades instead of crashing.
    step_index = max(0, min(step_index, len(steps) - 1))

    # >> points at the current step so the model doesn't have to count.
    numbered = "\n".join(
        f"{i + 1}. {'>> ' if i == step_index else ''}{s}"
        for i, s in enumerate(steps)
    )

    # Reference facts for any instrument named in the detection state or in
    # the question itself, so "what is this?" and "what do I check on a
    # needle holder?" can both be answered without the model improvising.
    named = instruments.mentioned_in(f"{detection_summary} {question}")
    facts = instruments.facts_for_prompt(named)
    reference = f"Instrument reference:\n{facts}\n" if facts else ""

    instruction = TRIGGERS[trigger]
    ask = f"Task: {instruction}" if instruction else f"User question: {question}"

    return (
        f"Station: {station.replace('_', ' ').title()}\n"
        f"Steps for this station (>> marks the user's current step):\n{numbered}\n"
        f"Current step: {step_index + 1} of {len(steps)}\n"
        f"Live detection state: {detection_summary or 'no detections reported'}\n"
        f"{reference}\n"
        f"{ask}"
    )


def ask_spai(station: str, step_index: int, detection_summary: str, question: str,
             steps: list[str] | None = None, history=None, trigger: str = "question") -> str:
    prompt = build_context(station, step_index, detection_summary, question, steps, trigger)
    return ask_llm(SYSTEM_PROMPT, prompt, history=clean_history(history))


if __name__ == "__main__":
    # Quick check with the question that started this whole feature.
    print(ask_spai(
        station="decontamination",
        step_index=1,
        detection_summary="gloves detected, no bare hand, 2 instruments detected",
        question="what do I do with what's in my hands?",
    ))
