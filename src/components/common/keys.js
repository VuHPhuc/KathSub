// Who gets a key press: the control that has the focus, or the shortcuts of the page

const CONTROLS = 'button, select, input, textarea, [contenteditable="true"]';
export const isControl = (el) => Boolean(el?.closest?.(CONTROLS));

// Typing goes here, and Ctrl+Z is the field's own text undo. Sliders, checkboxes and colour pickers keep the focus after
// use but have neither, so there the app's undo applies.
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);
export function isTextField(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has((el.getAttribute('type') || 'text').toLowerCase());
}

// Space presses what has the focus. A slider has no use for it, so there it goes on to the player.
export const takesSpace = (el) => Boolean(el?.closest?.('button, [role="button"], select, textarea, input:not([type="range"]), [contenteditable="true"]'));

// onKeyDown of a panel: Space on a button presses it (the browser does that) and does not reach the player
export function keepSpaceOnButton(e) {
  if (e.code === 'Space' && e.target.closest('button')) e.stopPropagation();
}

// These have keys of their own (Enter, Esc, Tab), so their buttons keep the focus: without it Delete would remove the
// selected line behind them. The last one is the button about to open a popover.
const OWN_KEYS = '.find-bar, [role="dialog"], [role="menu"], [aria-haspopup][aria-expanded="false"]';

// onClickCapture of a panel: a mouse click does not leave the focus on the button, so S, Delete and Space go on working
// after it. A click made with the keyboard (detail 0) keeps the focus.
export function releaseMouseFocus(e) {
  if (e.detail > 0 && !e.target.closest(OWN_KEYS)) e.target.closest('button')?.blur();
}
