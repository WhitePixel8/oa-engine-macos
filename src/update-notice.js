// "Update available": a blinking light in the right corner of the status line when the owner has published a newer version
// (version and link are set in the server's panel, Settings -> "Обновление программы"). A click opens Settings -> Program
// version, where the update is downloaded and installed (app-settings.js).
const CHECK_EVERY = 6 * 60 * 60 * 1000;

async function check() {
  let state;
  try {
    const response = await fetch("/api/update");
    if (!response.ok) return;
    state = await response.json();
  } catch {
    return; // offline: the next check will tell
  }
  const bar = document.getElementById("status-bar");
  let link = document.getElementById("status-update");
  if (!state.available || !bar) { link?.remove(); return; }
  if (!link) {
    link = document.createElement("button");
    link.type = "button";
    link.id = "status-update";
    link.className = "status-update";
    link.addEventListener("click", () => document.dispatchEvent(new CustomEvent("oa:open-app-settings")));
    link.innerHTML = '<span class="status-update-light" aria-hidden="true"></span><span class="status-update-text">Доступно обновление</span> <span class="status-update-version"></span>';
    bar.append(link);
  }
  link.querySelector(".status-update-version").textContent = state.latest;
  link.title = state.notes || "Открыть настройки: скачать и установить новую версию";
}

export function initUpdateNotice() {
  void check();
  setInterval(() => void check(), CHECK_EVERY);
}
