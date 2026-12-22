// Settings -> View: the size of the whole program, of the text in the track rows, and the height of a track's block.
// Each one scales only what it names: the program size is the window's own zoom (everything keeps its proportions); the track text
// grows the words in the track rows, not the play button, checkbox, waveform or row menu; the row height changes the block and its
// waveform, never the text. A value is set by dragging, by the mouse wheel over its row or by typing the percent; a wheel turn, a
// typed value or the reset glides there instead of jumping. Saved per computer in localStorage.
const KEY = "the-roll-display";
export const DISPLAY_LIMITS = { app: [80, 130], text: [85, 150] };
export const ROW_HEIGHTS = ["compact", "normal", "comfortable", "spacious"];
const DEFAULTS = { app: 100, text: 100, rows: "normal" };
const WHEEL_STEP = 2; // percent per wheel notch
const GLIDE_MS = 220;

// tenths of a percent, so a glide moves in small steps; what is saved is a whole percent
function percent(value, [low, high], fallback) {
  const number = Math.round(Number(value) * 10) / 10;
  return Number.isFinite(number) && value !== null && value !== "" ? Math.min(high, Math.max(low, number)) : fallback;
}

export function normalizeDisplay(value) {
  return {
    app: percent(value?.app, DISPLAY_LIMITS.app, DEFAULTS.app),
    text: percent(value?.text, DISPLAY_LIMITS.text, DEFAULTS.text),
    rows: ROW_HEIGHTS.includes(value?.rows) ? value.rows : DEFAULTS.rows
  };
}

// The program size is the window's own zoom (WebView2, like Ctrl + mouse wheel): the page then lays itself out for the window again.
// A CSS zoom on the page shrank every height measured from the window too and left an empty band below the player.
const inDesktopApp = () => new URLSearchParams(globalThis.location?.search || "").get("desktop") === "1";
const zoom = { wanted: null, sent: null, busy: false, waiting: false };

// one call to the window at a time, always with the newest value: a drag or a glide never queues up a backlog of zoom steps
async function sendZoom() {
  const api = globalThis.pywebview?.api;
  if (!api?.set_zoom) {
    if (!zoom.waiting) {
      zoom.waiting = true;
      globalThis.addEventListener?.("pywebviewready", () => { zoom.waiting = false; void sendZoom(); }, { once: true });
    }
    return;
  }
  if (zoom.busy || zoom.wanted === zoom.sent) return;
  zoom.busy = true;
  const value = zoom.wanted;
  try {
    await api.set_zoom(value / 100);
  } catch {
    // the window is closing
  }
  zoom.sent = value;
  zoom.busy = false;
  void sendZoom();
}

export function applyDisplay(value, root = document.documentElement) {
  const display = normalizeDisplay(value);
  if (inDesktopApp()) {
    zoom.wanted = display.app;
    void sendZoom();
  }
  root.style.setProperty("--track-text", String(display.text / 100));
  if (display.rows === "normal") delete root.dataset.trackRows;
  else root.dataset.trackRows = display.rows;
  return display;
}

export function loadDisplay() {
  try {
    return normalizeDisplay(JSON.parse(localStorage.getItem(KEY) || "{}"));
  } catch {
    return normalizeDisplay({});
  }
}

function saveDisplay(display) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ app: Math.round(display.app), text: Math.round(display.text), rows: display.rows }));
  } catch {
    // no storage (private window): the choice lasts until the window closes
  }
}

export function initDisplaySettings() {
  const $ = (id) => document.getElementById(id);
  const controls = {
    app: { slider: $("display-app"), field: $("display-app-value") },
    text: { slider: $("display-text"), field: $("display-text-value") }
  };
  const rows = $("display-rows");
  let display = applyDisplay(loadDisplay());
  let goal = { ...display }; // where a glide is heading: more wheel notches add to it
  let frame = 0;
  if (!controls.app.slider || !controls.text.slider || !rows) return;
  // in a plain browser (the from-source check copy) the browser's own Ctrl +/- zooms the page
  controls.app.slider.closest(".display-row").hidden = !inDesktopApp();

  const show = () => {
    for (const [name, { slider, field }] of Object.entries(controls)) {
      slider.value = display[name];
      slider.style.setProperty("--fill", ((display[name] - slider.min) / (slider.max - slider.min)) * 100 + "%");
      if (document.activeElement !== field) field.value = Math.round(display[name]);
    }
    rows.value = display.rows;
  };
  const set = (value) => {
    display = applyDisplay(value);
    show();
  };
  const settle = () => {
    goal = { ...display };
    saveDisplay(display);
  };
  // a wheel turn, a typed value or the reset: ease out to the new value over a fifth of a second
  const glide = (patch) => {
    goal = normalizeDisplay({ ...goal, ...patch });
    const from = { ...display };
    const started = performance.now();
    cancelAnimationFrame(frame);
    const step = (now) => {
      const progress = Math.min(1, (now - started) / GLIDE_MS);
      const eased = 1 - (1 - progress) ** 3;
      set({ ...goal, app: from.app + (goal.app - from.app) * eased, text: from.text + (goal.text - from.text) * eased });
      if (progress < 1) frame = requestAnimationFrame(step);
      else settle();
    };
    frame = requestAnimationFrame(step);
  };

  for (const [name, { slider, field }] of Object.entries(controls)) {
    slider.addEventListener("input", () => {
      cancelAnimationFrame(frame);
      set({ ...display, [name]: slider.value });
    });
    slider.addEventListener("change", settle);
    const typed = () => glide({ [name]: field.value });
    field.addEventListener("change", typed);
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") field.blur();
      if (event.key === "Escape") { field.value = Math.round(display[name]); field.blur(); }
    });
    field.addEventListener("blur", () => { field.value = Math.round(display[name]); });
    slider.closest(".display-row").addEventListener("wheel", (event) => {
      event.preventDefault();
      const notches = Math.sign(event.deltaY) || 0;
      glide({ [name]: Math.round(goal[name]) - notches * WHEEL_STEP });
    }, { passive: false });
  }
  rows.addEventListener("change", () => {
    set({ ...display, rows: rows.value });
    settle();
  });
  $("display-reset").addEventListener("click", () => glide(DEFAULTS));
  show();
}
