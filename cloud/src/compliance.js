// The sterile-processing workflow state machine. Port of
// backend/app/compliance/engine.py, but the state is a plain object stored in
// D1 (one row per headset + run) instead of an object in process memory.

export const STEPS = ['decontamination', 'inspection', 'tray_assembly', 'packaging', 'seal_validation'];
export const EVENTS = ['start_step', 'complete_step', 'contamination', 'acknowledge'];

export const freshState = () => ({
  state: 'not_started',
  current_step: null,
  step_before_halt: null,
  completed_steps: 0,
  event_count: 0,
});

export const payload = (w) => ({ state: w.state, current_step: w.current_step, event_count: w.event_count });

// Mutates `w`; returns { accepted, message }.
export function processEvent(w, event, step = null) {
  const accept = (message) => ({ accepted: true, message });
  const reject = (message) => ({ accepted: false, message });
  let result;

  if (event === 'contamination') {
    if (w.state === 'halted') result = reject('Already halted for contamination.');
    else {
      w.step_before_halt = w.current_step;
      w.state = 'halted';
      result = accept('Contamination detected — workflow halted. Acknowledge to resume.');
    }
  } else if (event === 'acknowledge') {
    if (w.state !== 'halted') result = reject('Nothing to acknowledge — workflow is not halted.');
    else {
      w.current_step = w.step_before_halt;
      w.step_before_halt = null;
      w.state = w.current_step ? 'in_progress' : 'not_started';
      result = accept('Contamination acknowledged — workflow resumed.');
    }
  } else if (event === 'start_step') {
    if (w.state === 'halted') result = reject('Workflow halted — acknowledge contamination before continuing.');
    else if (w.state === 'complete') result = reject('Workflow already complete.');
    else if (!step) result = reject('No step specified to start.');
    else {
      const expected = STEPS[w.completed_steps];
      if (step !== expected) result = reject(`Out-of-order step. Expected ${expected}, got ${step}.`);
      else {
        w.state = 'in_progress';
        w.current_step = step;
        result = accept(`Started ${step}.`);
      }
    }
  } else if (event === 'complete_step') {
    const active = w.current_step;
    if (w.state === 'halted') result = reject('Workflow halted — acknowledge contamination before continuing.');
    else if (w.state !== 'in_progress' || !active) result = reject('No step in progress to complete.');
    else if (step !== active) result = reject(`Tried to complete ${step || 'nothing'}, but current step is ${active}.`);
    else {
      w.completed_steps += 1;
      if (w.completed_steps >= STEPS.length) {
        w.state = 'complete';
        w.current_step = null;
        result = accept(`Completed ${active}. Workflow complete.`);
      } else {
        w.state = 'in_progress';
        w.current_step = null; // next step must be explicitly started
        result = accept(`Completed ${active}.`);
      }
    }
  } else {
    result = reject('Unknown event.');
  }

  w.event_count += 1;
  return result;
}
