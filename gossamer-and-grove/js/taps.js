// Double-tap zoom guard. iOS Safari ignores both `touch-action: manipulation` and `user-scalable=no` for double-tap
// zoom, so a quick second tap anywhere zoomed the page. Cancelling the second tap's touchend stops Safari reading
// the pair as a double tap. That also cancels the tap's click, so a tap on a control gets its click from here.

const WINDOW = 350;    // ms from the last touchend that makes a tap the second of a double tap
const SLOP = 10;       // px a finger may move and still count as a tap
const CONTROL = 'button, a[href], [role="button"], label, summary';
const TEXT = 'input, select, textarea, [contenteditable]';

export function guardDoubleTap() {
  let last = 0;        // time of the last single-finger touchend
  let multi = false;   // this touch began or became a pinch
  let x0 = 0, y0 = 0;
  let owed = null;     // the control clicked from here; a native click for the same tap is dropped
  let owedAt = 0;

  document.addEventListener('touchstart', e => {
    owed = null;       // a native click for the last tap would have come by now
    if (e.touches.length > 1) { multi = true; return; }
    multi = false;
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
  }, { passive: true, capture: true });

  document.addEventListener('touchend', e => {
    if (e.touches.length || e.changedTouches.length !== 1) return;     // a finger is still down: a pinch
    if (multi) { last = 0; return; }                                     // the last finger of a pinch
    const now = performance.now(), prev = last;
    last = now;
    const t = e.target instanceof Element ? e.target : null;
    if (!t || t.closest(TEXT) || now - prev > WINDOW || !e.cancelable) return;
    e.preventDefault();
    const p = e.changedTouches[0];
    if (Math.hypot(p.clientX - x0, p.clientY - y0) > SLOP) return;     // a swipe, not a tap
    const c = t.closest(CONTROL);
    if (!c) return;
    // the click Safari would have sent goes to the control under the finger, so it must still be this one
    const under = document.elementFromPoint(p.clientX, p.clientY);
    if (!under || !c.contains(under)) return;
    owed = c; owedAt = now;
    c.click();
  }, { passive: false, capture: true });

  // A browser that still sends the native click after the cancelled touchend would click the control twice.
  document.addEventListener('click', e => {
    if (!owed || !e.isTrusted) return;
    const c = owed;
    owed = null;
    // that click comes straight after the touchend; a later one (a mouse, say) is a click of its own
    if (performance.now() - owedAt < 600 && e.target instanceof Node && c.contains(e.target)) {
      e.stopImmediatePropagation(); e.preventDefault();
    }
  }, true);
}
