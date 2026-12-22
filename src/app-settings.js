import { initShortcuts } from "./shortcuts.js";
// Settings -> Program version: the installed version, "Check for updates", the download of a newer version with its progress
// (also in the status line at the bottom left, status-bar.js reads #app-update) and "Install and restart"; below it, what changed
// in each version (changelog.json, newest first). The owner publishes a version in the server panel: number, notes, setup link.
import { initDisplaySettings } from "./display-scale.js";

const POLL_MS = 500;

const $ = (id) => document.getElementById(id);
let pollTimer = 0;
let lastUpdate = null;

async function getJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "HTTP " + response.status);
  return data;
}

const megabytes = (bytes) => (bytes / 1048576).toFixed(bytes >= 104857600 ? 0 : 1);

function showDownload(progress) {
  const box = $("app-update");
  box.dataset.state = progress.state;
  box.hidden = progress.state === "idle";
  const bar = $("app-update-bar");
  const share = progress.total ? progress.done / progress.total : 0;
  if (progress.state === "downloading" && !progress.total) bar.removeAttribute("value");
  else bar.value = progress.state === "downloading" ? share : 1;
  $("app-update-count").textContent = progress.state === "downloading"
    ? megabytes(progress.done) + (progress.total ? " / " + megabytes(progress.total) : "") + " MB" + (progress.total ? " · " + Math.round(share * 100) + "%" : "")
    : "";
  const titles = {
    downloading: "Скачивание обновления " + progress.version,
    ready: "Обновление " + progress.version + " скачано",
    installing: "Установка обновления " + progress.version + "…",
    launched: "Открыт установщик версии " + progress.version,
    error: "Не удалось скачать обновление"
  };
  $("app-update-title").textContent = titles[progress.state] || "";
  if (progress.state === "error") $("app-update-notes").textContent = progress.error || "";
  else if (lastUpdate?.notes) $("app-update-notes").textContent = lastUpdate.notes;
  $("app-update-download").hidden = !(lastUpdate?.available && (progress.state === "idle" || progress.state === "error"));
  $("app-update-download").textContent = progress.state === "error" ? "Скачать ещё раз" : "Скачать обновление";
  $("app-update-install").hidden = progress.state !== "ready";
  $("app-update-install").textContent = progress.installed ? "Установить и перезапустить" : "Открыть установщик";
  if (progress.state === "installing") {
    $("app-update-notes").textContent = "Программа закроется, установщик заменит файлы и откроет новую версию.";
  }
}

async function poll() {
  window.clearTimeout(pollTimer);
  let progress;
  try {
    progress = await getJson("/api/update/progress");
  } catch {
    return;
  }
  showDownload(progress);
  if (progress.state === "downloading") pollTimer = window.setTimeout(poll, POLL_MS);
}

async function check(force) {
  const state = $("app-version-state");
  const note = $("app-version-note");
  const button = $("app-update-check");
  button.disabled = true;
  state.textContent = force ? "проверка…" : "";
  try {
    lastUpdate = await getJson("/api/update" + (force ? "?force=1" : ""));
    $("app-version-current").textContent = lastUpdate.current;
    document.querySelector("#open-app-settings .update-dot")?.classList.toggle("is-on", Boolean(lastUpdate.available));
    if (lastUpdate.available) {
      state.textContent = "доступно " + lastUpdate.latest;
      note.textContent = "Вышла новая версия " + lastUpdate.latest + ". Скачай её здесь: файлы программы обновятся, твои данные (база жанров, вход в аккаунт) останутся.";
    } else {
      state.textContent = "последняя версия";
      note.textContent = "У тебя последняя версия программы.";
    }
  } catch {
    state.textContent = "нет связи";
    note.textContent = "Не удалось проверить обновления: нет связи с сервером. Попробуй позже.";
  } finally {
    button.disabled = false;
  }
  await poll();
}

async function renderChangelog() {
  const host = $("app-changelog");
  let versions = [];
  try {
    versions = await getJson("/changelog.json");
  } catch {
    host.textContent = "Список изменений недоступен.";
    return;
  }
  host.replaceChildren(...versions.map((entry) => {
    const block = document.createElement("article");
    block.className = "app-changelog-entry";
    const head = document.createElement("div");
    head.className = "app-changelog-head";
    const version = document.createElement("strong");
    version.textContent = entry.version;
    const date = document.createElement("span");
    date.textContent = entry.date || "";
    head.append(version, date);
    const list = document.createElement("ul");
    for (const change of entry.changes || []) {
      const item = document.createElement("li");
      item.textContent = change;
      list.append(item);
    }
    block.append(head, list);
    return block;
  }));
}

async function download() {
  $("app-update-download").disabled = true;
  try {
    showDownload(await getJson("/api/update/download", { method: "POST" }));
  } catch (error) {
    showDownload({ state: "error", version: lastUpdate?.latest || "", done: 0, total: 0, error: error.message });
  } finally {
    $("app-update-download").disabled = false;
  }
  await poll();
}

async function install() {
  $("app-update-install").disabled = true;
  try {
    showDownload(await getJson("/api/update/install", { method: "POST" }));
  } catch (error) {
    showDownload({ state: "error", version: lastUpdate?.latest || "", done: 0, total: 0, error: error.message });
  } finally {
    $("app-update-install").disabled = false;
  }
}

// Settings tabs: "Sources" (where track data comes from, keys, Spotify), "View" (interface size), "About" (version, update, what's new).
// Opening a tab is announced (oa:settings-tab) so the Sources tab can refresh its statuses, as its own window once did.
function showSettingsTab(name) {
  for (const tab of document.querySelectorAll(".settings-tabs [role=tab]")) {
    const on = tab.id === "settings-tab-" + name;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = !on;
  }
  $("app-settings-dialog")?.setAttribute("data-tab", name);
  document.dispatchEvent(new CustomEvent("oa:settings-tab", { detail: name }));
}

function initSettingsTabs() {
  const tabs = Array.from(document.querySelectorAll(".settings-tabs [role=tab]"));
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => showSettingsTab(tab.id.replace("settings-tab-", "")));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const next = tabs[(index + (["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : tabs.length - 1)) % tabs.length];
      showSettingsTab(next.id.replace("settings-tab-", ""));
      next.focus();
    });
  });
}

export function openAppSettings(tab = "sources") {
  showSettingsTab(typeof tab === "string" ? tab : "sources");
  const dialog = $("app-settings-dialog");
  if (dialog && !dialog.open && typeof dialog.showModal === "function") dialog.showModal();
  void check(false);
}

export function initAppSettings() {
  initDisplaySettings(); // first: the saved sizes apply before anything is drawn
  const dialog = $("app-settings-dialog");
  if (!dialog) return;
  initSettingsTabs();
  initShortcuts();
  $("open-app-settings").addEventListener("click", openAppSettings);
  $("app-settings-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  $("app-update-check").addEventListener("click", () => void check(true));
  $("app-update-download").addEventListener("click", () => void download());
  $("app-update-install").addEventListener("click", () => void install());
  document.addEventListener("oa:open-app-settings", () => openAppSettings("about")); // the update notice: the version tab
  void renderChangelog();
  void check(false); // the version number and the dot on the Settings button, also with the window closed
}
