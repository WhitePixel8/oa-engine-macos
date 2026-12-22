// Every <dialog> of the program behaves like a window: drag it by its title area, resize it from the bottom-right corner.
// It still opens centred and straight; the position and size are forgotten when it closes.
const PROTECTED = "button, input, select, textarea, a, label, canvas, summary, progress, [contenteditable], [role='slider']";
const DRAG_ZONE_HEIGHT = 64;
const GRIP = 26; // size of the resize corner in px
const VISIBLE_MARGIN = 80;
const FIELDS = ["position", "margin", "transform", "left", "top", "width", "height", "maxWidth", "maxHeight", "inset"];

let suppressClick = false;

// The status line and the notifications live in the top layer too and are put back on top whenever a dialog opens,
// so a message is never hidden behind the window you are working in.
const OVERLAYS = ["status-bar", "toast-region"];
function promoteOverlays() {
  for (const id of OVERLAYS) {
    const node = document.getElementById(id);
    if (!node || typeof node.showPopover !== "function") continue;
    try {
      if (!node.hasAttribute("popover")) node.setAttribute("popover", "manual");
      if (node.matches(":popover-open")) node.hidePopover();
      node.showPopover();
    } catch {
      node.removeAttribute("popover"); // an old engine: stay an ordinary element
    }
  }
}

const watchers = new WeakMap();

// A dialog stays exactly where the browser centres it until the person grabs it: only then is it pinned by its top-left corner.
// (Pinning on open froze the dialog at its first size, and content that arrived a moment later pushed it down the screen.)
function anchor(dialog) {
  if (dialog.dataset.windowed || !dialog.open) return;
  const rect = dialog.getBoundingClientRect();
  if (!rect.width) return;
  // the window keeps exactly the size it has now: its own width and its own size limits, read before it is pinned
  // (replacing the limits with 96vw / 96vh made a window jump bigger on a mere click on its edge)
  const style = getComputedStyle(dialog);
  Object.assign(dialog.style, {
    position: "fixed", margin: "0", transform: "none", inset: "auto",
    left: rect.left + "px", top: rect.top + "px", width: rect.width + "px",
    maxWidth: style.maxWidth === "none" ? "96vw" : style.maxWidth, maxHeight: style.maxHeight === "none" ? "96vh" : style.maxHeight
  });
  dialog.dataset.windowed = "1";
  // content that grows later must not push the bottom edge off the screen
  const watcher = new ResizeObserver(() => {
    if (document.body.classList.contains("is-resizing-window")) return;
    const now = dialog.getBoundingClientRect();
    const overflow = now.bottom - (window.innerHeight - 8);
    if (overflow > 0) dialog.style.top = Math.max(0, now.top - overflow) + "px";
  });
  watcher.observe(dialog);
  watchers.set(dialog, watcher);
}

function release(dialog) {
  watchers.get(dialog)?.disconnect();
  watchers.delete(dialog);
  for (const field of FIELDS) dialog.style[field] = "";
  delete dialog.dataset.windowed;
}

function keepInside(dialog) {
  const rect = dialog.getBoundingClientRect();
  const left = Math.min(Math.max(rect.left, VISIBLE_MARGIN - rect.width), window.innerWidth - VISIBLE_MARGIN);
  const top = Math.min(Math.max(rect.top, 0), window.innerHeight - 40);
  dialog.style.left = left + "px";
  dialog.style.top = top + "px";
}

function startDrag(event, dialog) {
  anchor(dialog);
  const start = { x: event.clientX, y: event.clientY, left: parseFloat(dialog.style.left) || 0, top: parseFloat(dialog.style.top) || 0 };
  dialog.setPointerCapture?.(event.pointerId);
  document.body.classList.add("is-dragging-window");
  const move = (next) => {
    const rect = dialog.getBoundingClientRect();
    dialog.style.left = Math.min(Math.max(start.left + next.clientX - start.x, VISIBLE_MARGIN - rect.width), window.innerWidth - VISIBLE_MARGIN) + "px";
    dialog.style.top = Math.min(Math.max(start.top + next.clientY - start.y, 0), window.innerHeight - 40) + "px";
  };
  const finish = () => {
    dialog.removeEventListener("pointermove", move);
    dialog.removeEventListener("pointerup", finish);
    dialog.removeEventListener("pointercancel", finish);
    document.body.classList.remove("is-dragging-window");
    suppressClick = true; // the release over the dialog's own padding must not count as a click on the backdrop
    setTimeout(() => { suppressClick = false; }, 0);
  };
  dialog.addEventListener("pointermove", move);
  dialog.addEventListener("pointerup", finish);
  dialog.addEventListener("pointercancel", finish);
}

export function initDialogWindows() {
  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const dialog = event.target instanceof Element ? event.target.closest("dialog[open]") : null;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.target === dialog && event.clientX > rect.right - GRIP && event.clientY > rect.bottom - GRIP) {
      anchor(dialog); // resizing from the corner: keep the top-left corner where it is
      suppressClick = true;
      document.body.classList.add("is-resizing-window");
      const clear = () => setTimeout(() => { suppressClick = false; document.body.classList.remove("is-resizing-window"); }, 0);
      window.addEventListener("pointerup", clear, { once: true });
      return;
    }
    if (event.target.closest(PROTECTED)) return;
    const inTitle = event.target.closest(".dialog-heading, .confirm-dialog-title") || event.clientY - rect.top < DRAG_ZONE_HEIGHT;
    if (!inTitle) return;
    startDrag(event, dialog);
  }, true);

  // after a drag or a resize the browser reports a click on the dialog itself; the dialogs treat that as "click outside"
  document.addEventListener("click", (event) => {
    if (suppressClick && event.target instanceof HTMLDialogElement) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  }, true);

  new MutationObserver((records) => {
    for (const record of records) {
      const dialog = record.target;
      if (!(dialog instanceof HTMLDialogElement)) continue;
      if (dialog.open) promoteOverlays();
      else release(dialog);
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["open"], subtree: true });

  window.addEventListener("resize", () => {
    document.querySelectorAll("dialog[open][data-windowed]").forEach(keepInside);
  });
  promoteOverlays();
  window.addEventListener("load", promoteOverlays, { once: true }); // the status line is built a moment after the page
}
