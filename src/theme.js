// Colour themes, switched by a button next to the language globe. Dark is the designed palette; light and ember are whole-page colour filters
// (styles.css); pine, vinyl and concrete are real palettes generated from styles.css (tools/themes/build.mjs -> src/themes/*.css).
const THEMES = [["dark", "Тёмная"], ["light", "Светлая"], ["ember", "Закат"], ["pine", "Хвоя"], ["vinyl", "Винил"], ["concrete", "Бетон"]];
const SWATCHES = { dark: "#13172b", light: "#f1efe6", ember: "#8b2f4e", pine: "#a8c98a", vinyl: "#ff4a3d", concrete: "#ff6a00" };
const STORAGE_KEY = "oa-theme";
// two sliders (0 = none, 100 = most): how glassy the windows are and how glassy the buttons are
const GLASS = {
  ui: { key: "oa-glass-windows", property: "--glass", fallback: 50 },
  btn: { key: "oa-glass-buttons-v2", property: "--glass-btn", fallback: 0 } // new keys: earlier experiments must not override these defaults
};

function readGlass(kind) {
  const { key, fallback } = GLASS[kind];
  try {
    const raw = localStorage.getItem(key);
    const stored = Number(raw);
    if (raw !== null && Number.isFinite(stored)) return Math.min(100, Math.max(0, Math.round(stored)));
  } catch { /* storage blocked */ }
  return fallback;
}

const glass = { ui: readGlass("ui"), btn: readGlass("btn") };
const GLASS_CLASS = { ui: "glass-ui", btn: "glass-btn" }; // the glass styles exist only while their slider is above 0, so 0 means the original look

// The lens of the glass buttons: an SVG displacement filter used as a backdrop filter. Its map is neutral in the middle and bends towards
// the edges, so what lies behind a button looks slightly magnified at its rim, like through a drop of water. SVG attributes cannot read a CSS
// variable, so there is one filter per strength step and the slider picks one (--glass-lens).
const LENS_STEPS = 10;
const LENS_MAP = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" preserveAspectRatio="none"><defs>'
  + '<linearGradient id="r" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#000"/><stop offset=".26" stop-color="#800000"/><stop offset=".74" stop-color="#800000"/><stop offset="1" stop-color="#f00"/></linearGradient>'
  + '<linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#000"/><stop offset=".34" stop-color="#008000"/><stop offset=".66" stop-color="#008000"/><stop offset="1" stop-color="#0f0"/></linearGradient>'
  + '</defs><rect width="100" height="100" fill="url(#r)"/><rect width="100" height="100" fill="url(#g)" style="mix-blend-mode:screen"/></svg>');

function buildLensFilters() {
  if (document.getElementById("glass-lens-filters") || !document.body) return;
  const steps = Array.from({ length: LENS_STEPS + 1 }, (_, step) => (
    '<filter id="glass-lens-' + step + '" x="0" y="0" width="1" height="1" primitiveUnits="objectBoundingBox" color-interpolation-filters="sRGB">'
    + '<feImage href="' + LENS_MAP + '" x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="map"/>'
    + '<feDisplacementMap in="SourceGraphic" in2="map" scale="' + (-0.16 * step / LENS_STEPS).toFixed(3) + '" xChannelSelector="R" yChannelSelector="G"/>'
    + "</filter>")).join("");
  document.body.insertAdjacentHTML("afterbegin", '<svg id="glass-lens-filters" width="0" height="0" aria-hidden="true" style="position:absolute;width:0;height:0">' + steps + "</svg>");
}

// Everything that gets glass (the same list as in styles.css). Before the glass touches an element, its own corner radius, background and
// border are written onto it (--r0, --bg0, --bc0) and it is marked [data-glass-base]: the glass grows from exactly that look, so moving the
// slider off 0 changes nothing visible. An unmarked element keeps its plain look, which is also what is read here.
const GLASS_TARGETS = ".button-quiet, .button-outline, .button-icon, .button-tape, .button-paper, .text-button, .genre-label, .genre-swap, .genre-picker-trigger, "
  + ".wave-style-switch button, .compute-modes button, .transport-button, .play-button, .row-play, .row-remove, .spectrum-button, .conv-chip, .button-danger, "
  + "#sort-tracks, select, .analysis-option, .source-toggle, .conv-toggle, summary, label:has(> input[type='radio']), .nav-item, .shelf-toggle, .edit-track-button";

function stampGlassBase(scope) {
  const found = scope.querySelectorAll ? [...scope.querySelectorAll(GLASS_TARGETS)] : [];
  if (scope.matches?.(GLASS_TARGETS)) found.push(scope);
  for (const element of found) {
    if (element.hasAttribute("data-glass-base")) continue;
    const style = getComputedStyle(element);
    element.style.setProperty("--r0", style.borderTopLeftRadius.split(" ")[0] || "0px");
    element.style.setProperty("--bg0", style.backgroundColor);
    element.style.setProperty("--bc0", style.borderTopColor);
    element.setAttribute("data-glass-base", "");
  }
}

function clearGlassBase() {
  document.querySelectorAll("[data-glass-base]").forEach((element) => {
    element.removeAttribute("data-glass-base");
    ["--r0", "--bg0", "--bc0"].forEach((name) => element.style.removeProperty(name));
  });
}

let glassWatcher = null;
let pendingGlass = [];
function watchGlassTargets(on) {
  if (!on) {
    glassWatcher?.disconnect();
    glassWatcher = null;
    return;
  }
  if (glassWatcher || !document.body) return;
  stampGlassBase(document);
  // rows, menus and dialogs drawn later are marked as they appear (in one batch per frame)
  glassWatcher = new MutationObserver((records) => {
    if (!pendingGlass.length) requestAnimationFrame(() => {
      const scopes = pendingGlass;
      pendingGlass = [];
      scopes.forEach((scope) => { if (scope.isConnected) stampGlassBase(scope); });
    });
    for (const record of records) record.addedNodes.forEach((node) => { if (node.nodeType === 1) pendingGlass.push(node); });
  });
  glassWatcher.observe(document.body, { childList: true, subtree: true });
}

function applyGlass(kind) {
  const root = document.documentElement;
  if (kind === "btn" && glass.btn > 0) watchGlassTargets(true); // marked before the glass class arrives
  root.style.setProperty(GLASS[kind].property, String(glass[kind] / 100));
  root.classList.toggle(GLASS_CLASS[kind], glass[kind] > 0);
  if (kind === "btn") {
    root.style.setProperty("--glass-lens", "url(#glass-lens-" + Math.round(glass.btn / 100 * LENS_STEPS) + ")");
    if (glass.btn === 0) watchGlassTargets(false);
  }
}

for (const kind of Object.keys(GLASS)) applyGlass(kind);

function setGlass(kind, percent) {
  glass[kind] = Math.min(100, Math.max(0, Math.round(percent)));
  applyGlass(kind);
  try { localStorage.setItem(GLASS[kind].key, String(glass[kind])); } catch { /* private window */ }
}

function readTheme() {
  try {
    let stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "forest") stored = "pine"; // the old green theme became "Хвоя"
    if (THEMES.some(([code]) => code === stored)) return stored;
  } catch { /* storage blocked */ }
  return "dark";
}

let theme = readTheme();
document.documentElement.dataset.theme = theme;

function setTheme(code, menu) {
  theme = code;
  const glassOn = document.documentElement.classList.contains("glass-btn");
  document.documentElement.classList.remove("glass-btn");
  clearGlassBase(); // another theme has other button colours and corners: they are read again
  document.documentElement.dataset.theme = code;
  if (glassOn) {
    stampGlassBase(document);
    document.documentElement.classList.add("glass-btn");
  }
  try { localStorage.setItem(STORAGE_KEY, code); } catch { /* private window */ }
  menu?.querySelectorAll("[data-theme-choice]").forEach((item) => item.setAttribute("aria-checked", String(item.dataset.themeChoice === code)));
}

function build() {
  const host = document.querySelector(".header-actions");
  if (!host || document.getElementById("theme-toggle")) return;
  const style = document.createElement("style");
  style.textContent = `
    .theme-switcher { position: relative; display: inline-flex; }
    #theme-toggle { width: 34px; height: 34px; display: inline-grid; place-items: center; color: var(--tape); border-color: #4a5280; }
    #theme-toggle .icon { width: 19px; height: 19px; }
    #theme-menu { position: absolute; top: calc(100% + 8px); right: 0; z-index: 400; min-width: 168px; margin: 0; padding: 6px; list-style: none;
      background: var(--case-raised); border: 1px solid var(--rule); border-radius: 10px; box-shadow: 0 14px 36px rgba(0, 0, 0, .55); }
    #theme-menu[hidden] { display: none; }
    #theme-menu { max-height: calc(100vh - 70px); overflow-y: auto; }
    #theme-menu button { width: 100%; display: flex; align-items: center; gap: 10px; padding: 8px 10px; background: transparent; border: 0; border-radius: 7px;
      color: var(--paper); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    #theme-menu button:hover, #theme-menu button:focus-visible { background: var(--rule-soft); color: var(--paper-bright); outline: none; }
    #theme-menu button[aria-checked="true"] { color: var(--signal); }
    #theme-menu .theme-glass { margin-top: 4px; padding: 8px 10px 6px; border-top: 1px solid var(--rule); }
    #theme-menu .theme-glass label { display: grid; grid-template-columns: 1fr auto; gap: 6px 8px; align-items: center; color: var(--paper); font-size: 13px; }
    #theme-menu .theme-glass output { color: var(--paper-muted); font-variant-numeric: tabular-nums; font-size: 12px; }
    #theme-menu .theme-glass input { grid-column: 1 / -1; width: 100%; margin: 0; accent-color: var(--signal); cursor: pointer; }
    #theme-menu button[aria-checked="true"]::after { content: "✓"; margin-left: auto; }
    #theme-menu i { width: 14px; height: 14px; border-radius: 50%; border: 1px solid rgb(255 255 255 / 35%); flex: none; }`;
  document.head.append(style);
  const wrapper = document.createElement("div");
  wrapper.className = "theme-switcher";
  wrapper.innerHTML = '<button class="button-icon" id="theme-toggle" type="button" aria-haspopup="menu" aria-expanded="false" title="Тема оформления">'
    + '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-width="1.5"/>'
    + '<path d="M10 2.5a7.5 7.5 0 0 1 0 15z" fill="currentColor"/></svg></button>'
    + '<ul id="theme-menu" role="menu" hidden>'
    + THEMES.map(([code, name]) => '<li role="none"><button type="button" role="menuitemradio" data-theme-choice="' + code + '" aria-checked="' + (code === theme)
      + '"><i style="background:' + SWATCHES[code] + '"></i><span>' + name + "</span></button></li>").join("")
    + '<li class="theme-glass" role="none"><label><span>Окна</span><output id="theme-glass-ui-value">' + glass.ui + '%</output>'
    + '<input id="theme-glass-ui" data-glass="ui" type="range" min="0" max="100" step="1" value="' + glass.ui + '" aria-label="Прозрачность окон" title="Стекло окон и панелей: 0 — как раньше, 100 — прозрачные с размытием фона"></label></li>'
    + '<li class="theme-glass" role="none"><label><span>Кнопки</span><output id="theme-glass-btn-value">' + glass.btn + '%</output>'
    + '<input id="theme-glass-btn" data-glass="btn" type="range" min="0" max="100" step="1" value="' + glass.btn + '" aria-label="Стекло кнопок" title="Стеклянные кнопки: 0 — как раньше, 100 — прозрачный кристальный хрусталь с бликами"></label></li>'
    + "</ul>";
  const globe = host.querySelector(".language-switcher");
  if (globe) globe.before(wrapper); else host.append(wrapper);
  const toggle = wrapper.querySelector("#theme-toggle");
  const menu = wrapper.querySelector("#theme-menu");
  const close = () => { menu.hidden = true; toggle.setAttribute("aria-expanded", "false"); };
  toggle.addEventListener("click", () => {
    menu.hidden = !menu.hidden;
    toggle.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) menu.querySelector('[aria-checked="true"]')?.focus();
  });
  menu.addEventListener("click", (event) => {
    const item = event.target.closest?.("[data-theme-choice]");
    if (!item) return;
    close();
    setTheme(item.dataset.themeChoice, menu);
  });
  for (const slider of wrapper.querySelectorAll("input[data-glass]")) {
    const kind = slider.dataset.glass;
    const readout = wrapper.querySelector("#theme-glass-" + kind + "-value");
    slider.addEventListener("input", () => {
      setGlass(kind, Number(slider.value));
      readout.textContent = glass[kind] + "%";
    });
    slider.addEventListener("dblclick", () => { // double-click: back to the default
      slider.value = String(GLASS[kind].fallback);
      slider.dispatchEvent(new Event("input"));
    });
  }
  document.addEventListener("click", (event) => { if (!wrapper.contains(event.target)) close(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !menu.hidden) { close(); toggle.focus(); } });
}

function startGlass() {
  buildLensFilters();
  if (glass.btn > 0) {
    // the page is there now: read the plain look of every button, then let the glass grow from it
    document.documentElement.classList.remove("glass-btn");
    watchGlassTargets(true);
    document.documentElement.classList.add("glass-btn");
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", build, { once: true });
  document.addEventListener("DOMContentLoaded", startGlass, { once: true });
} else {
  build();
  startGlass();
}
