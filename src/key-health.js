import { translate as t, onLanguageChange } from "./i18n.js";

export const KEY_LABELS = { acoustid: "AcoustID", discogs: "Discogs", gemini: "Gemini", lastfm: "Last.fm" };
const names = Object.keys(KEY_LABELS);
const labels = {
  missing: "не указан", saved: "ключ сохранён", checking: "Проверяю…", ok: "Ключ работает",
  pro: "Нужен Pro", invalid: "Ключ отклонён", denied: "Нет доступа", limited: "Лимит запросов", unavailable: "Нет ответа"
};
const tips = {
  pro: "Last.fm требует подписку Pro для получения тегов. Проверьте подписку владельца ключа.",
  invalid: "Сервис отклонил ключ. Проверьте его или сохраните новый.",
  denied: "Проверьте разрешения ключа и доступ к API.",
  limited: "Лимит запросов исчерпан. Повторите проверку позже.",
  unavailable: "Не удалось проверить ключ. Проверьте сеть или повторите попытку позже."
};
const issues = { pro: "Нужен Pro", invalid: "Замените ключ", denied: "Проверьте доступ", limited: "Лимит запросов" };
const states = new Map();
let showSource;
const byId = id => document.getElementById(id);

function render() {
  const problems = [];
  for (const name of names) {
    const record = states.get(name);
    const state = record?.checking ? "checking" : record?.state || "missing";
    const pill = byId(name + "-key-status");
    pill.textContent = t(labels[state]);
    pill.dataset.state = state === "ok" ? "connected" : state === "checking" ? "checking"
      : ["invalid", "denied", "pro"].includes(state) ? "error" : tips[state] ? "pending" : "disconnected";
    pill.title = t(tips[state] || "");
    byId(name + "-key-remove").disabled = !record;
    const panel = pill.closest(".src-panel");
    panel.classList.toggle("has-key-error", ["invalid", "denied", "pro"].includes(state));
    let note = byId(name + "-key-hint");
    if (!note) {
      note = document.createElement("p");
      note.id = name + "-key-hint";
      note.className = "key-health-hint";
      panel.append(note);
    }
    note.textContent = pill.title;
    note.hidden = !note.textContent;
    if (issues[record?.state]) problems.push(name);
  }
  const control = byId("check-source-keys");
  const busy = [...states.values()].some(item => item.checking);
  control.disabled = busy || !states.size;
  control.textContent = t(busy ? "Проверяю…" : "Проверить ключи");
  const bar = byId("status-bar");
  let alert = byId("status-key-warning");
  if (!bar || !problems.length) { alert?.remove(); return; }
  problems.sort((a,b) => Number(states.get(a).state === "limited") - Number(states.get(b).state === "limited"));
  if (!alert) {
    alert = document.createElement("button");
    alert.type = "button";
    alert.id = "status-key-warning";
    alert.className = "status-update key-warning";
    alert.setAttribute("aria-live", "polite");
    alert.innerHTML = '<span class="status-update-light" aria-hidden="true"></span><span class="key-warning-label"></span>';
    alert.addEventListener("click", () => {
      const target = byId(alert.dataset.source + "-key-input");
      showSource();
      requestAnimationFrame(() => {
        target.scrollIntoView({block: "center"});
        target.focus({preventScroll: true});
      });
    });
    bar.insertBefore(alert, byId("status-update"));
  }
  const first = problems[0];
  alert.dataset.source = first;
  alert.title = problems.map(name => KEY_LABELS[name] + " · " + t(tips[states.get(name).state])).join("\n");
  alert.setAttribute("aria-label", alert.title);
  alert.lastElementChild.textContent = KEY_LABELS[first] + " · " + t(issues[states.get(first).state])
    + (problems.length > 1 ? " +" + (problems.length - 1) : "");
}

async function check(name, force = false) {
  const record = states.get(name);
  if (!record || record.checking) return;
  record.checking = true;
  record.checked = Date.now();
  render();
  let state = "unavailable";
  try {
    const response = await fetch("/api/settings/keys/check", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({name, force}), mode: "same-origin", redirect: "error",
      signal: AbortSignal.timeout(12000)
    });
    if (response.ok) {
      const result = await response.json();
      if (Object.hasOwn(labels, result.state)) state = result.state;
    }
  } catch { /* Offline or timeout. Never blame the key for a failed connection. */ }
  if (record !== states.get(name)) return;
  record.checking = false;
  if (state === "missing") states.delete(name);
  else record.state = state;
  render();
}

function checkAll(force = false) {
  for (const name of states.keys()) void check(name, force);
}

export function syncKeyHealth(keys, changed) {
  for (const name of names) {
    if (!keys[name]) states.delete(name);
    else if (!states.has(name) || changed === name) {
      states.set(name, { state: "saved" });
      void check(name, changed === name);
    }
  }
  render();
}

export function checkSourceErrors(results) {
  if (!Array.isArray(results)) return;
  for (const item of results) {
    const name = item?.source;
    const record = states.get(name);
    if (!record || !item.error || Date.now() - record.checked < 60000) continue;
    if (/401|403|429|400|ключ|токен|invalid|quota|api key/i.test(item.error)) void check(name, true);
  }
}

export function initKeyHealth(open) {
  showSource = open;
  byId("check-source-keys").addEventListener("click", () => checkAll(true));
  onLanguageChange(render);
  window.addEventListener("oa:access-restored", () => checkAll(true));
  window.addEventListener("online", () => checkAll(true));
  setInterval(() => {
    for (const [name, record] of states) {
      const retry = ["limited", "unavailable"].includes(record.state) ? 5 : 60;
      if (Date.now() - record.checked >= retry * 60000) void check(name);
    }
  }, 60000);
}
