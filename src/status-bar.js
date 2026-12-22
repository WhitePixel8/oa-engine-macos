// Thin status line at the very bottom of the window (like the one in Explorer or Rekordbox): what the program is doing right now,
// the queue counter with a slim progress bar, and the latest notification. It mirrors the texts the analysis panel already keeps
// (already translated into the interface language), so everything the app says during a scan ends up here.
const LABEL = "queue-progress-label";
const CURRENT = "queue-progress-current";
const COUNT = "queue-progress-count";
const PERCENT = "queue-progress-percent";
const PROGRESS = "queue-progress";
const TOAST_REGION = "toast-region";

function build() {
  if (document.getElementById("status-bar")) return;
  const bar = document.createElement("footer");
  bar.id = "status-bar";
  bar.className = "status-bar";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-live", "off"); // the analysis panel keeps the live region; this line is a visual copy
  bar.innerHTML = '<span class="status-light" aria-hidden="true"></span><span class="status-text" id="status-bar-text"></span>'
    + '<span class="status-meter"><progress id="status-bar-progress" value="0" max="1" aria-hidden="true"></progress></span>'
    + '<span class="status-count" id="status-bar-count"></span>';
  document.body.append(bar);
  const text = bar.querySelector("#status-bar-text");
  const count = bar.querySelector("#status-bar-count");
  const meter = bar.querySelector("#status-bar-progress");
  const read = (id) => document.getElementById(id)?.textContent.trim() ?? "";
  let toastText = "";
  let toastTimer = 0;

  const refresh = () => {
    // a running program update (Settings -> Program version) first: its title, megabytes and bar
    const updating = document.getElementById("app-update");
    if (updating && ["downloading", "installing"].includes(updating.dataset.state)) {
      const updateBar = document.getElementById("app-update-bar");
      text.textContent = toastText || read("app-update-title");
      text.title = text.textContent;
      bar.classList.toggle("is-notice", Boolean(toastText));
      meter.max = 1;
      meter.value = updateBar?.hasAttribute("value") ? Number(updateBar.value) || 0 : 0;
      count.textContent = read("app-update-count");
      bar.classList.add("is-busy");
      return;
    }
    // a running export (the block under "Export copies") comes first: its file, its own counter and bar
    const exporting = document.getElementById("export-progress");
    if (exporting && !exporting.hidden && exporting.dataset.state === "busy") {
      const exportBar = document.getElementById("export-progress-bar");
      const share = exportBar?.hasAttribute("value") ? Number(exportBar.value) || 0 : 0;
      text.textContent = toastText || [read("export-progress-title"), read("export-progress-detail")].filter(Boolean).join(" — ");
      text.title = text.textContent;
      bar.classList.toggle("is-notice", Boolean(toastText));
      meter.max = 1;
      meter.value = share;
      count.textContent = [read("export-progress-count"), read("export-progress-count") ? Math.round(share * 100) + "%" : ""].filter(Boolean).join(" · ");
      bar.classList.add("is-busy");
      return;
    }
    const activity = [read(LABEL), read(CURRENT)].filter(Boolean).join(" — ");
    text.textContent = toastText || activity;
    text.title = text.textContent;
    bar.classList.toggle("is-notice", Boolean(toastText));
    const source = document.getElementById(PROGRESS);
    meter.max = Number(source?.max) || 1;
    meter.value = Number(source?.value) || 0;
    const percent = read(PERCENT);
    count.textContent = [read(COUNT), percent].filter((part) => part && part !== "0 / 0" && part !== "0%").join(" · ");
    bar.classList.toggle("is-busy", Number(source?.value) > 0 && Number(source?.value) < Number(source?.max));
  };

  const watcher = new MutationObserver(refresh);
  for (const id of [LABEL, CURRENT, COUNT, PERCENT]) {
    const node = document.getElementById(id);
    if (node) watcher.observe(node, { childList: true, characterData: true, subtree: true });
  }
  const progress = document.getElementById(PROGRESS);
  if (progress) watcher.observe(progress, { attributes: true, attributeFilter: ["value", "max"] });
  const exporting = document.getElementById("export-progress");
  const updating = document.getElementById("app-update");
  if (updating) watcher.observe(updating, { attributes: true, attributeFilter: ["hidden", "data-state"], childList: true, characterData: true, subtree: true });
  if (exporting) watcher.observe(exporting, { attributes: true, attributeFilter: ["hidden", "data-state", "value"], childList: true, characterData: true, subtree: true });

  const region = document.getElementById(TOAST_REGION);
  if (region) {
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          const message = node.textContent?.trim();
          if (!message) continue;
          toastText = message;
          window.clearTimeout(toastTimer);
          toastTimer = window.setTimeout(() => { toastText = ""; refresh(); }, 7000);
        }
      }
      refresh();
    }).observe(region, { childList: true });
  }
  refresh();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build, { once: true });
else build();
