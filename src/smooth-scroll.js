// Soft, inertial wheel scrolling (the iOS feel): the wheel moves a target and the list glides towards it.
// Touch and keyboard scrolling stay native; scrollbar drags too.
const EASE = 0.14;

export function smoothScroll(element) {
  if (!element || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let target = 0;
  let frame = 0;

  const step = () => {
    const distance = target - element.scrollTop;
    if (Math.abs(distance) < 0.5) {
      element.scrollTop = target;
      frame = 0;
      return;
    }
    element.scrollTop += distance * EASE;
    frame = requestAnimationFrame(step);
  };

  element.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.shiftKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    // a nested scrollable area under the pointer keeps its own wheel
    for (let node = event.target; node && node !== element; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(node).overflowY)) return;
    }
    const lines = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? element.clientHeight : 1;
    const max = element.scrollHeight - element.clientHeight;
    if (!frame) target = element.scrollTop;
    target = Math.max(0, Math.min(max, target + event.deltaY * lines));
    event.preventDefault();
    if (!frame) frame = requestAnimationFrame(step);
  }, { passive: false });

  // a drag of the scrollbar or a key press must not be fought by a running glide
  const stop = () => { if (frame) { cancelAnimationFrame(frame); frame = 0; } };
  element.addEventListener("pointerdown", stop);
  element.addEventListener("keydown", stop);
}
