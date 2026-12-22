// Interface language. The app's source texts are Russian; every other language is a dictionary keyed by that Russian text
// (src/i18n/<code>.js, generated), applied to whatever reaches the DOM: static markup, dynamic rows, tooltips, dialogs and toasts.
// "{0}" in a key stands for a value the code inserts. English is the default.
export const LANGUAGES = [
  ["en", "English"], ["ru", "Русский"], ["es", "Español"], ["de", "Deutsch"], ["fr", "Français"],
  ["it", "Italiano"], ["pt", "Português"], ["zh", "中文"], ["ja", "日本語"], ["ko", "한국어"]
];

const STORAGE_KEY = "oa-language";
const DEFAULT_LANGUAGE = "en";
const CYRILLIC = /[А-Яа-яЁё]/;
const ATTRIBUTES = ["title", "placeholder", "aria-label", "alt", "aria-valuetext", "data-tooltip", "data-tip", "data-hint"];
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "TEXTAREA", "NOSCRIPT"]);

let language = DEFAULT_LANGUAGE;
let dictionary = new Map();
let patterns = [];
const cache = new Map();
const originalText = new WeakMap(); // text node -> the Russian text the code wrote
const writtenText = new WeakMap(); // text node -> what we put there (to ignore our own mutations)
const originalAttributes = new WeakMap(); // element -> { attribute: Russian text }
const writtenAttributes = new WeakMap();
const listeners = new Set();
let observer = null;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cyrillicCount(text) {
  return (text.match(/[А-Яа-яЁё]/g) ?? []).length;
}

function buildPatterns(entries) {
  const list = [];
  for (const [key, value] of entries) {
    if (/\{\d+\}/.test(key) && /[:·]$/.test(key)) {
      // "{0} трека анализируются параллельно ·" followed by more text: translate the lead-in, keep the rest
      const lead = key.split(/\{\d+\}/);
      const groups = lead.length - 1;
      list.push({ regex: new RegExp("^" + lead.map(escapeRegExp).join("(.*?)") + "\\s*(.+)$", "s"), prefix: lead[0], template: value + " {" + groups + "}", wordy: true, weight: lead.join("").length - 1 });
    }
    if (!/\{\d+\}/.test(key)) {
      // "Не удалось открыть:" / "ПАМЯТЬ ·" — the code appends details after a lead-in: translate the lead-in, keep the rest
      if (/[:·]$/.test(key)) list.push({ regex: new RegExp("^" + escapeRegExp(key) + "\\s*(.+)$", "s"), prefix: key, template: value + " {0}", wordy: true, weight: key.length - 1 });
      continue;
    }
    const parts = key.split(/\{\d+\}/);
    const literal = parts.join("");
    const regex = new RegExp("^" + parts.map(escapeRegExp).join("(.*?)") + "$", "s");
    const greedy = parts.length > 2 ? new RegExp("^" + parts.map(escapeRegExp).join("(.*)") + "$", "s") : null; // for texts where a value itself contains the separator
    // A pattern with little fixed text ("{0} из {1}") may only swallow values without words, or it would mangle track titles.
    const wordy = (literal.match(/[A-Za-zА-Яа-яЁё]/g) ?? []).length >= 8;
    list.push({ regex, greedy, prefix: parts[0], template: value, wordy, weight: literal.length });
  }
  return list.sort((first, second) => second.weight - first.weight);
}

// A whole-text match: exact key, a "{0}" pattern, or "5 треков"-style number plus unit. undefined when nothing fits.
function direct(core, depth) {
  const exact = dictionary.get(core);
  if (exact !== undefined) return exact;
  for (const pattern of patterns) {
    if (pattern.prefix && !core.startsWith(pattern.prefix)) continue; // most patterns open with fixed text: no regex needed
    let best;
    for (const regex of [pattern.regex, pattern.greedy]) {
      const match = regex?.exec(core);
      if (!match) continue;
      const values = match.slice(1);
      if (!pattern.wordy && values.some((value) => CYRILLIC.test(value))) continue;
      const filled = pattern.template.replace(/\{(\d+)\}/g, (_, index) => lookup(values[Number(index)] ?? "", depth + 1));
      if (best === undefined || cyrillicCount(filled) < cyrillicCount(best)) best = filled;
      if (!CYRILLIC.test(filled)) break;
    }
    if (best !== undefined) return best;
  }
  const counted = /^([\d.,\s]+) (\S+)$/.exec(core);
  const unit = counted ? dictionary.get(counted[2]) : undefined;
  return unit === undefined ? undefined : counted[1] + " " + unit;
}

const SPLITTERS = [[" · ", " · "], [/(?<=[.!?…]) /, " "], ["; ", "; "], [", ", ", "]];

function lookup(core, depth = 0) {
  const whole = direct(core, depth);
  if (whole !== undefined && !CYRILLIC.test(whole)) return whole;
  let best = whole;
  if (depth < 3) {
    // The code often glues several known texts together ("A · B", "Sentence one. Sentence two"): take the longest known runs.
    for (const [splitter, glue] of SPLITTERS) {
      const pieces = core.split(splitter);
      if (pieces.length < 2) continue;
      const out = [];
      let changed = false;
      for (let from = 0; from < pieces.length;) {
        let taken = null;
        let partial = null;
        for (let to = pieces.length; to > from; to--) {
          const chunk = pieces.slice(from, to).join(glue);
          const hit = direct(chunk, depth + 1);
          if (hit === undefined || hit === chunk) continue;
          if (!CYRILLIC.test(hit)) { taken = { hit, to }; break; }
          partial ??= { hit, to };
        }
        if (!taken) {
          const alone = lookup(pieces[from], depth + 1); // a single piece may itself split further (sentences, commas)
          if (!partial || cyrillicCount(alone) < cyrillicCount(partial.hit)) {
            if (alone !== pieces[from]) changed = true;
            out.push(alone);
            from += 1;
            continue;
          }
          taken = partial;
        }
        out.push(taken.hit);
        from = taken.to;
        changed = true;
      }
      if (!changed) continue;
      const joined = out.join(glue);
      if (best === undefined || cyrillicCount(joined) < cyrillicCount(best)) best = joined;
      if (!CYRILLIC.test(best)) break;
    }
  }
  if ((best === undefined || CYRILLIC.test(best)) && core.length <= 70) { // long texts are track names inside labels: not worth ~1000 searches each
    const covered = coverWithKnownTexts(core);
    if (covered !== undefined) best = covered;
  }
  return best ?? core;
}

// Last resort for texts the code assembled from known pieces in a way no key describes ("2 / 2 треков"): swap every known plain text
// found inside, longest first. Accepted only if that leaves no Russian at all, so ordinary Cyrillic track titles are never half-translated.
let plainKeys = null;
function coverWithKnownTexts(core) {
  if (!plainKeys) {
    plainKeys = [...dictionary.entries()].filter(([key]) => CYRILLIC.test(key) && !/\{\d+\}/.test(key) && key.length >= 3)
      .sort((first, second) => second[0].length - first[0].length);
  }
  let result = core;
  for (const [key, value] of plainKeys) {
    let from = result.indexOf(key);
    while (from !== -1) {
      const before = result[from - 1];
      const after = result[from + key.length];
      if ((before === undefined || !/[\p{L}\p{N}]/u.test(before)) && (after === undefined || !/[\p{L}\p{N}]/u.test(after))) {
        result = result.slice(0, from) + value + result.slice(from + key.length);
        from = result.indexOf(key, from + value.length);
      } else from = result.indexOf(key, from + 1);
    }
    if (!CYRILLIC.test(result)) return result;
  }
  return undefined;
}

export function translate(text) {
  if (language === "ru" || typeof text !== "string" || !CYRILLIC.test(text)) return text;
  const cached = cache.get(text);
  if (cached !== undefined) return cached;
  const lead = /^\s*/.exec(text)[0];
  const trail = /\s*$/.exec(text)[0];
  const body = text.slice(lead.length, text.length - trail.length);
  let result = lookup(body.replace(/\s+/g, " "));
  if (result === body.replace(/\s+/g, " ") && body.includes("\n")) {
    result = body.split("\n").map((line) => {
      const inner = /^(\s*)([\s\S]*?)(\s*)$/.exec(line);
      return inner[1] + lookup(inner[2].replace(/\s+/g, " ")) + inner[3];
    }).join("\n");
  }
  result = lead + result + trail;
  if (cache.size > 6000) cache.clear();
  cache.set(text, result);
  return result;
}

function translateTextNode(node) {
  const known = writtenText.get(node);
  if (known !== undefined && node.nodeValue === known) return; // already ours
  const source = node.nodeValue;
  if (!CYRILLIC.test(source)) {
    originalText.delete(node);
    return;
  }
  originalText.set(node, source);
  const result = translate(source);
  if (result !== source) {
    writtenText.set(node, result);
    node.nodeValue = result;
  } else writtenText.delete(node);
}

function translateAttributes(element) {
  for (const name of ATTRIBUTES) {
    if (!element.hasAttribute(name)) continue;
    const value = element.getAttribute(name);
    const written = writtenAttributes.get(element)?.[name];
    if (written !== undefined && value === written) continue;
    if (!CYRILLIC.test(value)) {
      if (originalAttributes.get(element)) delete originalAttributes.get(element)[name];
      continue;
    }
    if (!originalAttributes.has(element)) originalAttributes.set(element, {});
    originalAttributes.get(element)[name] = value;
    const result = translate(value);
    if (result !== value) {
      if (!writtenAttributes.has(element)) writtenAttributes.set(element, {});
      writtenAttributes.get(element)[name] = result;
      element.setAttribute(name, result);
    }
  }
}

function translateTree(root) {
  if (root.nodeType === Node.TEXT_NODE) {
    if (!SKIPPED_TAGS.has(root.parentNode?.nodeName)) translateTextNode(root);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  if (SKIPPED_TAGS.has(root.nodeName)) return;
  if (root.nodeType === Node.ELEMENT_NODE) translateAttributes(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => SKIPPED_TAGS.has(node.nodeName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) translateTextNode(node);
    else translateAttributes(node);
  }
}

// Switching language puts the Russian originals back first, then translates from them, so no round trip through another language.
function restoreOriginals(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.currentNode; node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      const source = originalText.get(node);
      if (source !== undefined && node.nodeValue === writtenText.get(node)) node.nodeValue = source;
      writtenText.delete(node);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const sources = originalAttributes.get(node);
      const written = writtenAttributes.get(node);
      if (sources && written) {
        for (const name of Object.keys(written)) {
          if (node.getAttribute(name) === written[name] && sources[name] !== undefined) node.setAttribute(name, sources[name]);
        }
      }
      writtenAttributes.delete(node);
    }
  }
}

function startObserver() {
  observer = new MutationObserver((records) => {
    observer.disconnect();
    try {
      for (const record of records) {
        if (record.type === "childList") record.addedNodes.forEach(translateTree);
        else if (record.type === "characterData") translateTree(record.target);
        else if (record.type === "attributes") translateAttributes(record.target);
      }
    } finally {
      observer.takeRecords();
      observe();
    }
  });
  observe();
}

function observe() {
  observer.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES
  });
}

async function loadDictionary(code) {
  if (code === "ru") return new Map();
  try {
    const module = await import("./i18n/" + code + ".js");
    return new Map(Object.entries(module.default));
  } catch (error) {
    console.warn("language bundle failed", code, error);
    return new Map();
  }
}

export function currentLanguage() {
  return language;
}

export function onLanguageChange(listener) {
  listener && listeners.add(listener);
}

export async function setLanguage(code) {
  if (!LANGUAGES.some(([known]) => known === code)) code = DEFAULT_LANGUAGE;
  const next = await loadDictionary(code);
  observer?.disconnect();
  restoreOriginals(document);
  language = code;
  dictionary = next;
  plainKeys = null;
  patterns = buildPatterns(next);
  cache.clear();
  document.documentElement.lang = code;
  translateTree(document);
  if (observer) observe();
  try { localStorage.setItem(STORAGE_KEY, code); } catch { /* private window */ }
  const menu = document.getElementById("language-menu");
  menu?.querySelectorAll("[data-language]").forEach((item) => item.setAttribute("aria-checked", String(item.dataset.language === code)));
  listeners.forEach((listener) => listener(code));
}

function buildSwitcher() {
  const host = document.querySelector(".header-actions");
  if (!host || document.getElementById("language-toggle")) return;
  const style = document.createElement("style");
  style.textContent = `
    .language-switcher { position: relative; display: inline-flex; }
    #language-toggle { width: 34px; height: 34px; display: inline-grid; place-items: center; }
    #language-menu { position: absolute; top: calc(100% + 8px); right: 0; z-index: 400; min-width: 168px; margin: 0; padding: 6px; list-style: none;
      background: var(--case-raised); border: 1px solid var(--rule); border-radius: 10px; box-shadow: 0 14px 36px rgba(0, 0, 0, .55); }
    #language-menu[hidden] { display: none; }
    #language-menu button { width: 100%; display: flex; justify-content: space-between; gap: 14px; align-items: center; padding: 8px 10px;
      background: transparent; border: 0; border-radius: 7px; color: var(--paper); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    #language-menu button:hover, #language-menu button:focus-visible { background: var(--rule-soft); color: var(--paper-bright); outline: none; }
    #language-menu button[aria-checked="true"] { color: var(--signal); }
    #language-menu button[aria-checked="true"]::after { content: "✓"; }
    @media (max-width: 760px) { .language-switcher { order: -1; } }`;
  document.head.append(style);
  const wrapper = document.createElement("div");
  wrapper.className = "language-switcher";
  wrapper.innerHTML = '<button class="button-icon" id="language-toggle" type="button" aria-haspopup="menu" aria-expanded="false" title="Language">'
    + '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-width="1.4"/>'
    + '<path d="M2.5 10h15M10 2.5c-3 3-3 12 0 15m0-15c3 3 3 12 0 15" fill="none" stroke="currentColor" stroke-width="1.2"/></svg></button>'
    + '<ul id="language-menu" role="menu" hidden>'
    + LANGUAGES.map(([code, name]) => '<li role="none"><button type="button" role="menuitemradio" lang="' + code + '" data-language="' + code
      + '" aria-checked="' + (code === language) + '"><span>' + name + "</span></button></li>").join("")
    + "</ul>";
  host.append(wrapper);
  const toggle = wrapper.querySelector("#language-toggle");
  const menu = wrapper.querySelector("#language-menu");
  const close = () => { menu.hidden = true; toggle.setAttribute("aria-expanded", "false"); };
  toggle.addEventListener("click", () => {
    menu.hidden = !menu.hidden;
    toggle.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) menu.querySelector('[aria-checked="true"]')?.focus();
  });
  menu.addEventListener("click", (event) => {
    const item = event.target.closest?.("[data-language]");
    if (!item) return;
    close();
    setLanguage(item.dataset.language);
  });
  document.addEventListener("click", (event) => { if (!wrapper.contains(event.target)) close(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !menu.hidden) { close(); toggle.focus(); } });
  toggle.title = translateTitle();
}

function translateTitle() {
  return LANGUAGES.find(([code]) => code === language)?.[1] || "Language";
}

function readStoredLanguage() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (LANGUAGES.some(([code]) => code === stored)) return stored;
  } catch { /* storage blocked */ }
  return DEFAULT_LANGUAGE;
}

// alert/confirm/prompt are native boxes outside the DOM, so they get the same treatment explicitly.
for (const name of ["alert", "confirm", "prompt"]) {
  const original = window[name]?.bind(window);
  if (original) window[name] = (message, ...rest) => original(translate(String(message ?? "")), ...rest);
}

if (typeof document !== "undefined") {
  const initial = readStoredLanguage();
  await setLanguage(initial);
  startObserver();
  document.getElementById("i18n-pending")?.remove(); // the page stays hidden until the first translation so Russian never flashes
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", buildSwitcher, { once: true });
  else buildSwitcher();
  window.oaI18n = { translate, setLanguage, currentLanguage, LANGUAGES };
}
