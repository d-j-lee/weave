'use strict';
// Shared by both local pages. Clearing the captured controls does not touch
// the person's draft, selection, focus, or an assistive click.
const { cancelPress, draftPlaced } = (() => {
  // Chromium can deliver a touch's mouse events and click after a whole
  // trip away and back. A new control in the same spot must not inherit
  // the old press either. Keyboard and assistive clicks have no pointer type.
  let presses = new WeakMap();
  let header = new WeakMap();
  let space = null;
  const interrupted = new WeakMap();
  const blur = () => {
    presses = new WeakMap();
    space = null;
  };
  const cancelPress = () => {
    blur();
    header = new WeakMap();
  };
  // Enter can be queued before a draft is placed or its destination
  // confirmed, yet reach the editor afterwards. Match the event clock,
  // without imposing any delay on a new key or on other text fields.
  const placed = new WeakMap();
  const draftPlaced = (...targets) => {
    cancelPress();
    const at = performance.now();
    for (const target of targets) placed.set(target, at);
  };
  const control = (event) => event.target.closest?.('button');
  // The host immediately gives the keys back to the sessions or Tower
  // while the header above it is being clicked. Only that press survives
  // a renderer blur. Leaving the window or changing pages cancels both.
  const held = (button) =>
    document.body.matches('.seated, .inTower') && button.closest('body > header') ? header : presses;
  // Enter activates on keydown. Space can activate on keyup even after
  // Windows locks with the same button still focused. Leave text input,
  // including composition and terminal keys, to its own controls.
  const composing = (event) => event.isComposing || event.keyCode === 229;
  window.addEventListener('keydown', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    if (event.key === 'Enter' && !composing(event) && event.timeStamp <= (placed.get(event.target.form || event.target) ?? -1)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const button = control(event);
    if (!button) return;
    if (document.hidden || event.repeat || composing(event)) return event.preventDefault();
    if (event.key === ' ') space = button;
  }, true);
  window.addEventListener('keyup', (event) => {
    if (event.key !== ' ') return;
    const button = control(event);
    // Preventing keyup leaves the button stuck in :active. Chromium gives
    // its native click the release timestamp, so suppress just that click.
    if (button && (button !== space || document.hidden || composing(event)))
      interrupted.set(button, event.timeStamp);
    space = null;
  }, true);
  window.addEventListener('pointerdown', (event) => {
    const button = control(event);
    if (button && event.isPrimary && !document.hidden)
      held(button).set(button, event.pointerId);
  }, true);
  window.addEventListener('pointercancel', (event) => {
    const button = control(event);
    if (button && held(button).get(button) === event.pointerId) held(button).delete(button);
  }, true);
  window.addEventListener('click', (event) => {
    const button = control(event);
    if (!button) return;
    if (!event.pointerType) {
      if (!event.isTrusted || interrupted.get(button) !== event.timeStamp) return;
      interrupted.delete(button);
    } else if (!document.hidden && held(button).get(button) === event.pointerId) {
      held(button).delete(button);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, true);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', cancelPress);

  return { cancelPress, draftPlaced };
})();
