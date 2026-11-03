// Undo / redo history of the document (subtitles + overlays). Pure functions, no store access, so the
// coalescing rules can be checked outside the app.
//
// A step is the { subtitles, overlays } pair as it was BEFORE a change. Store updates never mutate arrays or
// items in place, so keeping the references is enough; nothing is deep-copied.

export const HISTORY_LIMIT = 100;
// Typing fires one update per key press. Calls with the same key arriving less than this apart extend the
// step already recorded instead of adding one, so a typing run undoes in one go.
export const COALESCE_MS = 500;

// gesture: a mouse drag in progress ({ recorded, target }), or null. Everything between mousedown and mouseup
// is one step however long the mouse rests, and a second drag right after is a step of its own.
export const emptyHistory = () => ({ past: [], future: [], lastKey: null, lastAt: 0, gesture: null });

const capped = (list) => (list.length > HISTORY_LIMIT ? list.slice(list.length - HISTORY_LIMIT) : list);

// key: what kind of change on which item (e.g. "updateSubtitle:sub_1:text"); null never coalesces.
// target: the item a drag-capable change edits (e.g. "subtitle:sub_1"); null for every other change.
// Inside a gesture only the first change on the gesture's item records a step. Any other change (typing,
// add, delete, another item) means the gesture's mouseup never arrived: the gesture is over and that change
// is a step of its own, so later edits cannot hide inside a stale drag step.
export function recordChange(hist, before, key, now, target = null) {
  const g = hist.gesture;
  if (g && target && (g.target == null || g.target === target)) {
    return {
      past: g.recorded ? hist.past : capped([...hist.past, before]),
      future: [],
      lastKey: null,
      lastAt: 0,
      gesture: { recorded: true, target },
    };
  }
  if (g) hist = { ...hist, lastKey: null, lastAt: 0 }; // gesture closed here; no coalescing across it
  const sameRun = key != null && key === hist.lastKey && now - hist.lastAt < COALESCE_MS && hist.past.length > 0;
  return {
    past: sameRun ? hist.past : capped([...hist.past, before]),
    future: [], // a new change makes the undone steps unreachable
    lastKey: key,
    lastAt: now, // sliding window: a typing run stays one step while the keys keep coming
    gesture: null,
  };
}

// mousedown on something draggable. Always a fresh gesture: one left open by a lost mouseup is over.
export const beginGesture = (hist) => ({ ...hist, lastKey: null, lastAt: 0, gesture: { recorded: false, target: null } });

// mouseup / pointerup / pointercancel / window blur / tab hidden: the next change starts a new step
export const endGesture = (hist) => (hist.gesture ? { ...hist, gesture: null, lastKey: null, lastAt: 0 } : hist);

// After an undo / redo / save in the middle of a drag, the rest of that drag is a new step
const restartGesture = (gesture) => (gesture ? { recorded: false, target: gesture.target ?? null } : null);

// Returns { hist, doc } with the document to restore, or null when there is nothing to undo
export function undoStep(hist, current) {
  if (!hist.past.length) return null;
  return {
    doc: hist.past[hist.past.length - 1],
    hist: {
      past: hist.past.slice(0, -1),
      future: capped([...hist.future, current]),
      lastKey: null,
      lastAt: 0,
      gesture: restartGesture(hist.gesture),
    },
  };
}

export function redoStep(hist, current) {
  if (!hist.future.length) return null;
  return {
    doc: hist.future[hist.future.length - 1],
    hist: {
      past: capped([...hist.past, current]),
      future: hist.future.slice(0, -1),
      lastKey: null,
      lastAt: 0,
      gesture: restartGesture(hist.gesture),
    },
  };
}

// The next change starts a new step even within the coalescing window or a drag (e.g. right after a save)
export const breakCoalescing = (hist) => ({ ...hist, lastKey: null, lastAt: 0, gesture: restartGesture(hist.gesture) });
