// Analyze reads the source. Only Start processing may save a copy or replace a verified original.
// Desktop sources use short-lived import tokens, browser sources use Files or writable handles.
import { initComparison, initPresets } from "./master-comparison.js";
import { fetchDesktopAudioFile } from "./desktop-audio-import.js";
import { isSupportedAudioFile } from "./audio-formats.js";
import { collectDroppedEntries } from "./dropped-files.js";
import { drawDockDetail } from "./dock-wave.js";
import { translate } from "./i18n.js";

export const COLLECTION_MIME = "application/x-oa-collection";
const SETTINGS_KEY = "oa-mastering";
const OWN_FORMATS = { mp3: "mp3", flac: "flac", wav: "wav", aif: "aiff", aiff: "aiff" };
const STATUS = { queued: "В очереди", analyzing: "Анализ", ready: "Анализ завершён", busy: "Обработка…", done: "Готово", error: "Ошибка" };

const extensionOf = (name) => (String(name).match(/\.([a-z0-9]{1,8})$/i)?.[1] ?? "").toLowerCase();
const compact = (value) => (value >= 1e6 ? (value / 1e6).toFixed(1) + "M" : value >= 1e4 ? Math.round(value / 1e3) + "K" : String(value));
const signed = (value) => (value > 0 ? "+" : value < 0 ? "−" : "") + Math.abs(value).toFixed(1);

// Library sources and cache invalidation live in masteringLibrary in main.js.
export function initTrackMastering({ toast, escapeHtml, library, cpuBudget, parallelism }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("master-dialog");
  const state = { items: [], nextId: 1, running: false, outputPath: "", outputDir: null, selected: null };

  const settings = (() => {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {}; } catch { return {}; }
  })();
  if (settings.target) $("master-target").value = settings.target;
  if (settings.format) $("master-format").value = settings.format;
  $("master-pitch").checked = settings.pitch === true;
  $("master-replace").checked = false;
  initPresets();
  const player = initComparison(toast);
  function discard(item) {
    if (item?.preview) void fetch("/api/audio/master?mode=release", {
      method: "POST", headers: { "X-Import-Token": item.preview.token }
    }).catch(() => {});
  }
  const saveSettings = () => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ target: $("master-target").value, format: replacing() ? state.copyFormat : $("master-format").value, pitch: $("master-pitch").checked })); } catch { /* private window: settings are just not remembered */ }
  };
  const outputFormat = (item) => ($("master-format").value === "keep" ? OWN_FORMATS[extensionOf(item.name)] ?? "wav" : $("master-format").value);

  function add(entries) {
    if (state.running) return;
    const known = new Set(state.items.map((item) => item.key));
    let added = 0;
    for (const entry of entries) {
      if (!isSupportedAudioFile({ name: entry.name })) continue;
      const key = entry.record ? entry.key : (entry.key ?? entry.name) + "|" + (entry.size ?? "");
      if (known.has(key)) continue;
      known.add(key);
      state.items.push({ id: state.nextId++, key, name: entry.name, load: entry.load, record: entry.record, handle: entry.handle, state: "queued", report: null, note: "" });
      added += 1;
    }
    render();
    if (added) toast("Добавлено в Ultimate Audio Enhancer: " + added + ".");
    else if (entries.length) toast("Новых аудиофайлов не нашлось: они уже в списке или это не аудио.", "warning");
  }

  const fromFiles = (files) => files.map((file) => ({ name: file.name, size: file.size, key: file.webkitRelativePath || file.name, load: async () => file }));

  async function addCollection(key) {
    try {
      add(await library.items(key));
    } catch (error) {
      toast("Не удалось прочитать коллекцию: " + error.message, "error");
    }
  }

  function renderStats() {
    const done = state.items.filter((item) => item.state === "done");
    const decibels = done.reduce((sum, item) => sum + Math.abs((item.report.lufs_after ?? 0) - (item.report.lufs_before ?? item.report.lufs_after ?? 0)), 0);
    $("master-stat-db").textContent = decibels.toFixed(0);
    $("master-stat-clips").textContent = compact(done.reduce((sum, item) => sum + item.report.clips, 0));
    $("master-stat-done").textContent = String(done.length);
  }

  function cells(item) {
    const report = item.report;
    if (!report) return ["—", "—", "—", "—"];
    const dynamics = report.dynamics === "expansion" ? "Расширение " + signed(report.dynamics_db) + " dB" : report.dynamics === "compression" ? "Сжатие " + signed(report.dynamics_db) + " dB" : "Без изменений";
    const volume = (report.lufs_before == null ? "?" : signed(report.lufs_before)) + " → " + (report.lufs_after == null ? "—" : signed(report.lufs_after)) + " LUFS";
    const cents = Math.round(report.pitch_cents);
    const shown = (cents > 0 ? "+" : cents < 0 ? "−" : "") + Math.abs(cents) + " ct";
    // an unsure measurement (drums, noise) is shown with "?" and is never corrected
    const pitch = report.pitch_fixed ? shown + " → 0" : report.pitch_reliable === false ? shown + "?" : Math.abs(cents) >= 8 ? shown : "В строе";
    if (!report.wave.after) return [compact(report.clips), "—", report.lufs_before == null ? "—" : signed(report.lufs_before) + " LUFS", pitch];
    return [compact(report.clips), dynamics, volume, pitch];
  }

  function rowHtml(item) {
    const [clips, dynamics, volume, pitch] = cells(item);
    return '<tr data-master-id="' + item.id + '" data-state="' + item.state + '"' + (state.selected === item.id ? ' class="is-selected"' : "") + ">"
        + '<td class="master-name" title="' + escapeHtml(item.name) + '">' + escapeHtml(item.name) + "</td><td>" + clips + "</td><td>" + escapeHtml(dynamics) + "</td><td>"
        + escapeHtml(volume) + "</td><td>" + escapeHtml(pitch) + '</td><td><span class="master-status" data-state="' + item.state + '" title="' + escapeHtml(item.note) + '">'
        + escapeHtml(STATUS[item.state]) + "</span></td>"
        + '<td><button class="button-icon small-icon" type="button" data-master-remove="' + item.id + '" aria-label="Убрать из списка"' + (state.running ? " disabled" : "")
        + '><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button></td></tr>';
  }

  // one finished track repaints its own row only: a queue of a whole genre (thousands of rows) stays smooth
  function paintRow(item) {
    const row = $("master-rows").querySelector('[data-master-id="' + item.id + '"]');
    if (row) row.outerHTML = rowHtml(item);
    renderStats();
    if (state.selected === item.id || (!state.selected && item.report)) drawWaves();
  }

  function render() {
    if (!state.items.length && replacing()) {
      $("master-replace").checked = false;
      $("master-format").value = state.copyFormat || "keep";
    }
    $("master-rows").innerHTML = state.items.map(rowHtml).join("") || '<tr class="master-empty"><td colspan="7">Перетащи сюда файлы, папки или жанры и сеты из левой панели, либо выбери их кнопками выше.</td></tr>';
    controls();
    renderStats();
    drawWaves();
  }

  // One before / after panel, drawn like the spectrum window: the player's RGB waveform (red = lows, green = mids, blue = highs) on the
  // same full-scale for both sides, so a level change shows as a smaller or larger wave, plus dashed level lines and labelled markers
  // of what was changed (repaired clips on "before", the limiter's work on "after").
  function drawPanel(canvas, report, side) {
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const view = report?.wave;
    const bands = view?.[side];
    // layout from top to bottom: a strip for the labels, the waveform (with headroom), a marker lane, the time axis
    const strip = 18, lane = 7, axis = 14;
    const waveTop = strip, waveH = height - strip - lane - axis - 4;
    const laneTop = waveTop + waveH + 2;
    const center = waveTop + waveH / 2;
    const REFERENCE = 1.18;  // full scale sits a little inside the panel, so the dashed level lines never stick to its edge
    const half = waveH * 0.47;
    const style = getComputedStyle(canvas);
    const color = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
    context.font = "10.5px Consolas, \"Courier New\", monospace";
    context.strokeStyle = "rgb(255 255 255 / 9%)";
    context.beginPath();
    context.moveTo(0, Math.round(center) + 0.5);
    context.lineTo(width, Math.round(center) + 0.5);
    context.stroke();
    context.fillStyle = "rgb(0 0 0 / 22%)";
    context.fillRect(0, laneTop, width, lane);
    if (!bands?.peak?.length) return;
    const count = bands.peak.length;
    const detail = { duration: view.seconds, rate: count / view.seconds, reference: REFERENCE, peak: Float32Array.from(bands.peak),
      low: Float32Array.from(bands.low), mid: Float32Array.from(bands.mid), high: Float32Array.from(bands.high) };
    context.save();
    context.translate(0, waveTop);
    drawDockDetail(context, width, waveH, detail, { start: 0, span: view.seconds }, "rgb");
    context.restore();
    // Outline the original amplitude on the processed wave using the same vertical scale.
    if (side === "after") {
      context.strokeStyle = "rgba(115,229,255,0.78)";
      context.lineWidth = 1;
      for (const sign of [-1, 1]) {
        context.beginPath();
        view.before.peak.forEach((peak, i) => context.lineTo(width * i / count, center + sign * half * Math.min(1, peak / REFERENCE)));
        context.stroke();
      }
    }
    // a label on a dark pill, so it reads over any colour of the wave
    const pill = (text, x, y, fill, align = "left") => {
      const textWidth = context.measureText(text).width;
      const left = align === "right" ? x - textWidth - 8 : x;
      context.fillStyle = "rgb(8 10 22 / 78%)";
      context.beginPath();
      context.roundRect(left, y, textWidth + 8, 14, 4);
      context.fill();
      context.fillStyle = fill;
      context.textAlign = "left";
      context.textBaseline = "middle";
      context.fillText(text, left + 4, y + 7.5);
      return left;
    };
    const dashed = (decibels, stroke, label, fill) => {
      const offset = Math.min(1, 10 ** (decibels / 20) / REFERENCE) * half;
      context.save();
      context.setLineDash([6, 4]);
      context.strokeStyle = stroke;
      context.beginPath();
      for (const y of [Math.round(center - offset) + 0.5, Math.round(center + offset) + 0.5]) {
        context.moveTo(0, y);
        context.lineTo(width, y);
      }
      context.stroke();
      context.restore();
      pill(label, 6, Math.round(center - offset) - 15, fill);
    };
    const columnX = (index) => (index / count) * width;
    const columnW = Math.max(1, width / count);
    const notes = [];  // the labels of the top strip, right to left
    const lufs = side === "before" ? report.lufs_before : report.lufs_after;
    if (lufs != null) notes.push(["rgb(255 255 255 / 90%)", signed(lufs) + " LUFS"]);
    if (side === "before") {
      dashed(report.peak_before, "rgb(255 255 255 / 50%)", translate("пик {0} dBFS".replace("{0}", signed(report.peak_before))), "rgb(255 255 255 / 85%)");
      // the marker lane: red where flattened peaks were rebuilt, brighter where there were more of them
      const most = Math.max(1, ...view.clips);
      const warning = color("--warning", "#ff819e");
      context.fillStyle = warning;
      view.clips.forEach((clips, index) => {
        if (!clips) return;
        context.globalAlpha = 0.35 + 0.65 * Math.min(1, clips / most);
        context.fillRect(columnX(index), laneTop, columnW, lane);
      });
      context.globalAlpha = 1;
      if (report.clips && view.after) notes.push([warning, translate("восстановлено клипов: {0}".replace("{0}", compact(report.clips)))]);
    } else {
      dashed(view.ceiling, "rgb(120 255 190 / 80%)", translate("потолок {0} dBTP".replace("{0}", signed(view.ceiling))), "#8dffc4");
      // the marker lane: orange where the limiter turned peaks down, taller and brighter the more it took off (6 dB = full)
      const orange = color("--analysis-progress", "#ffa45e");
      context.fillStyle = orange;
      view.limiter_db.forEach((decibels, index) => {
        if (decibels > -0.3) return;
        const share = Math.min(1, -decibels / 6);
        context.globalAlpha = 0.45 + 0.55 * share;
        context.fillRect(columnX(index), laneTop + lane * (1 - Math.max(0.35, share)), columnW, lane * Math.max(0.35, share));
      });
      context.globalAlpha = 1;
      const deepest = Math.min(0, ...view.limiter_db);
      if (deepest < -0.3) notes.push([orange, translate("лимитер до {0} dB".replace("{0}", signed(deepest)))]);
      if (report.pitch_fixed) notes.push(["#c7b8ff", translate("строй {0} ct → 0".replace("{0}", signed(report.pitch_cents)))]);
    }
    let right = width - 4;
    for (const [fill, text] of notes) right = pill(text, right, 2, fill, "right") - 5;
    // time axis
    context.fillStyle = "rgb(255 255 255 / 55%)";
    context.strokeStyle = "rgb(255 255 255 / 22%)";
    context.textAlign = "center";
    context.textBaseline = "top";
    const axisTop = laneTop + lane;
    const stepSeconds = view.seconds > 600 ? 120 : view.seconds > 240 ? 60 : 30;
    for (let second = stepSeconds; second < view.seconds; second += stepSeconds) {
      const x = Math.round((second / view.seconds) * width) + 0.5;
      context.beginPath();
      context.moveTo(x, axisTop);
      context.lineTo(x, axisTop + 3);
      context.stroke();
      context.fillText(Math.floor(second / 60) + ":" + String(second % 60).padStart(2, "0"), x, axisTop + 3);
    }
  }

  function drawWaves() {
    const item = state.items.find((entry) => entry.id === state.selected) ?? state.items.find((entry) => entry.report);
    player.select(dialog.open ? item : null);
    $("master-wave-before").parentElement.querySelector("figcaption span").hidden = !item?.report?.wave?.after;
    $("master-wave-name").textContent = item ? item.name : "Выбери обработанный трек в таблице";
    drawPanel($("master-wave-before"), item?.report, "before");
    drawPanel($("master-wave-after"), item?.report, "after");
  }

  async function chooseOutput() {
    try {
      const native = window.pywebview?.api?.choose_output_folder;
      if (typeof native === "function") {
        const path = await native();
        if (!path) return false;
        state.outputPath = path;
        state.outputDir = null;
      } else {
        state.outputDir = await window.showDirectoryPicker({ mode: "readwrite", id: "mastering-output" });
        state.outputPath = "";
      }
      $("master-output-name").textContent = state.outputPath || state.outputDir.name;
      render();
      return true;
    } catch (error) {
      if (error?.name !== "AbortError") toast("Не удалось выбрать папку: " + error.message, "error");
      return false;
    }
  }

  async function uniqueName(directory, name) {
    const dot = name.lastIndexOf(".");
    for (let copy = 1; ; copy += 1) {
      const candidate = copy === 1 ? name : name.slice(0, dot) + " (" + copy + ")" + name.slice(dot);
      try {
        await directory.getFileHandle(candidate);
      } catch (error) {
        if (error?.name === "NotFoundError") return candidate;
        throw error;
      }
    }
  }

  const replacing = () => $("master-replace").checked;
  const needsAnalysis = (item) => !item.digest && item.state !== "done";
  const canReplace = (item) => OWN_FORMATS[extensionOf(item.name)] && (item.record || item.handle?.createWritable);
  const unavailable = "Для замены добавь оригиналы MP3, WAV, AIFF или FLAC через выбор файлов или папки.";

  function controls() {
    const pending = state.items.filter((item) => item.state !== "done");
    const analyze = pending.some(needsAnalysis);
    const blocked = replacing() && pending.some((item) => !canReplace(item));
    $("master-count").textContent = String(state.items.length);
    $("master-analyze").disabled = state.running || !analyze;
    $("master-start").disabled = state.running || analyze || !pending.length || blocked;
    $("master-start").title = blocked ? translate(unavailable) : "";
    $("master-warning").hidden = !blocked;
    $("master-warning").textContent = blocked ? translate(unavailable) : "";
    $("master-stop").hidden = !state.running;
    $("master-stop").disabled = !!state.stopping;
    $("master-start").hidden = state.running;
    $("master-clear").disabled = state.running || !state.items.length;
    $("master-open-output").hidden = replacing();
    $("master-open-output").disabled = !state.outputPath;
    $("master-output").parentElement.hidden = replacing();
    $("master-format").disabled = state.running || replacing();
    for (const id of ["files", "folder", "library", "library-add", "replace", "target", "pitch", "output"]) $("master-" + id).disabled = state.running;
    $("master-library-add").disabled ||= !$("master-library").selectedOptions[0] || $("master-library").selectedOptions[0].disabled;
  }

  async function processItem(item, analyze) {
    const replace = !analyze && replacing();
    const format = replace ? OWN_FORMATS[extensionOf(item.name)] : outputFormat(item);
    const record = await item.record?.();
    if (item.record && !record?.token) throw new Error(unavailable);
    const file = record ? undefined : item.handle ? await item.handle.getFile() : await item.load();
    const query = new URLSearchParams({ format, target: $("master-target").value, pitch: $("master-pitch").checked ? "1" : "0", name: item.name });
    const headers = { "X-Audio-Extension": extensionOf(item.name) || "wav" };
    const original = record ? () => fetchDesktopAudioFile(record) : replace
      ? await file.arrayBuffer().then(bytes => { const copy = new Blob([bytes], { type: file.type }); return () => copy; })
      : () => file;
    if (record) headers["X-Import-Token"] = record.token;
    if (analyze) query.set("mode", "preview");
    else {
      headers["X-Master-Digest"] = item.digest;
      if (item.preview) headers["X-Master-Preview"] = item.preview.token;
      if (replace && record) {
        query.set("replace", "1");
        query.set("preview", "1");
      }
      if (!replace && state.outputPath) query.set("output_dir", state.outputPath);
    }
    const response = await fetch("/api/audio/master?" + query, { method: "POST", body: file, headers });
    if (!response.ok) throw new Error(await response.json().then((answer) => answer.error).catch(() => "") || "Сервер вернул ошибку " + response.status + ".");
    if (analyze || (replace ? record : state.outputPath)) {
      const answer = await response.json();
      item.report = answer.report;
      discard(item);
      item.preview = analyze ? answer.after : answer.before;
      item.previewFormat = format;
      item.before = answer.before ? () => fetchDesktopAudioFile(answer.before) : original;
      item.after = answer.after ? () => fetchDesktopAudioFile(answer.after) : null;
      if (analyze) item.digest = answer.digest;
      else {
        item.note = "Сохранено как «" + answer.saved + "»";
        if (replace) library.replaced(record, answer);
      }
      return;
    }
    const report = JSON.parse(response.headers.get("X-Master-Report") || "null");
    const blob = await response.blob();
    const name = replace ? item.name : await uniqueName(state.outputDir, item.name.replace(/\.[^.]+$/, "") + "." + format);
    const handle = replace ? item.handle : await state.outputDir.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    try {
      await writer.write(blob);
      if (replace) {
        const current = await handle.getFile();
        if (current.size !== file.size || current.lastModified !== file.lastModified) throw new Error("Файл изменился. Повтори анализ.");
      }
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    discard(item);
    item.preview = null;
    item.before = original;
    item.after = () => handle.getFile();
    item.report = report;
    item.note = "Сохранено как «" + name + "»";
  }

  async function run(analyze) {
    if (state.running || $(analyze ? "master-analyze" : "master-start").disabled) return;
    const queue = state.items.filter((item) => analyze ? needsAnalysis(item) : item.state !== "done");
    state.running = true;
    state.stopping = false;
    render();
    try {
      if (!analyze && replacing()) {
        if (!window.confirm(translate("Заменить оригиналы? Это действие нельзя отменить.") + " (" + queue.length + ")")) return;
        for (const item of queue) {
          if (!item.record && await item.handle.requestPermission({ mode: "readwrite" }) !== "granted") {
            toast(unavailable, "warning");
            return;
          }
        }
      } else if (!analyze && !state.outputPath && !state.outputDir && !await chooseOutput()) return;
      player.stop();
      saveSettings();
      // Full stereo buffers and oversampling cost memory. Never exceed either user limit.
      const workers = Math.min(parallelism(queue.length), Math.max(1, Math.ceil(cpuBudget() / 2)), 4);
      let cursor = 0, failed = 0, done = 0, firstError = "";
      const work = async () => {
        while (!state.stopping && cursor < queue.length) {
          const item = queue[cursor++];
          item.state = analyze ? "analyzing" : "busy";
          item.note = "";
          paintRow(item);
          try {
            await processItem(item, analyze);
            item.state = analyze ? "ready" : "done";
            state.selected ??= item.id;
            done++;
          } catch (error) {
            item.state = "error";
            discard(item);
            item.preview = item.after = item.before = null;
            item.digest = null;
            item.report = null;
            item.note = error.message;
            firstError ||= item.note;
            failed++;
          }
          paintRow(item);
        }
      };
      await Promise.all(Array.from({ length: workers }, work));
      if (failed) toast(firstError + " (" + failed + ")", "warning");
      else if (!state.stopping) toast((analyze ? translate("Анализ") : "Ultimate Audio Enhancer") + " · " + done);
    } catch (error) {
      toast(error.message, "error");
    } finally {
      state.running = false;
      state.stopping = false;
      render();
    }
  }

  function fillLibrarySelect() {
    if (state.running) return;
    const select = $("master-library");
    const previous = select.value;
    const collections = library.collections();
    const option = (entry) => '<option value="' + escapeHtml(entry.key) + '"' + (entry.count ? "" : " disabled") + '>' + escapeHtml(entry.label) + " (" + entry.count + ")</option>";
    const group = (label, entries) => entries.length ? '<optgroup label="' + escapeHtml(translate(label)) + '">' + entries.map(option).join("") + '</optgroup>' : "";
    select.innerHTML = collections.filter((entry) => !entry.key.includes(":")).map(option).join("")
      + group("Плейлист", collections.filter((entry) => entry.key.startsWith("playlist:")))
      + group("Коллекции", collections.filter((entry) => /^(family|genre):/.test(entry.key)));
    select.value = collections.find((entry) => entry.key === previous && entry.count)?.key ?? collections.find((entry) => entry.count)?.key ?? "all";
    controls();
  }

  function open() {
    fillLibrarySelect();
    if (!dialog.open) dialog.show();
    render(); // not modal: genres and sets can be dragged in from the shelf
  }

  // drops: files and folders from Explorer, or a genre / set dragged from the left shelf
  dialog.addEventListener("dragover", (event) => {
    if (![...event.dataTransfer.types].some((type) => type === "Files" || type === COLLECTION_MIME)) return;
    event.preventDefault();
    event.stopPropagation(); // the app's own "drop music to import" overlay stays away while the drop is ours
    dialog.classList.add("is-drop-target");
  });
  dialog.addEventListener("dragleave", (event) => { if (!dialog.contains(event.relatedTarget)) dialog.classList.remove("is-drop-target"); });
  dialog.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    dialog.classList.remove("is-drop-target");
    const collection = event.dataTransfer.getData(COLLECTION_MIME);
    if (collection) {
      await addCollection(collection);
      return;
    }
    try {
      if (state.running) return;
      const bridge = window.pywebview?.api;
      const native = bridge?.dropped_audio_records && window.chrome?.webview?.postMessageWithAdditionalObjects;
      if (native) window.chrome.webview.postMessageWithAdditionalObjects("FilesDropped", event.dataTransfer.files);
      const entries = await collectDroppedEntries(event.dataTransfer);
      const records = native ? await bridge.dropped_audio_records().catch(() => []) : [];
      add(entries.map((entry) => {
        const matches = records.filter((record) => record.name === entry.name && Number(record.size) === entry.file?.size);
        if (matches.length === 1 && Number(matches[0].lastModified) === entry.file.lastModified) return nativeItem(matches[0]);
        return { name: entry.name, size: entry.file?.size, key: (entry.folder ? entry.folder + "/" : "") + entry.name,
          handle: entry.handle, load: async () => entry.file };
      }));
    } catch (error) {
      toast("Не удалось прочитать перетащенные файлы: " + error.message, "error");
    }
  });

  $("open-mastering").addEventListener("click", open);
  $("master-close").addEventListener("click", () => dialog.close());
  function nativeItem(record) {
    return { name: record.name, size: record.size, key: record.sourcePath, record: () => record };
  }

  async function pick(folder) {
    const api = window.pywebview?.api;
    const picker = folder ? api?.choose_audio_folder : api?.choose_audio_files;
    try {
      if (picker) add((await picker.call(api) ?? []).map(nativeItem));
      else if (!folder && window.showOpenFilePicker) {
        const handles = await window.showOpenFilePicker({ multiple: true, types: [{ description: "Audio", accept: { "audio/*": [".mp3", ".flac", ".wav", ".aif", ".aiff", ".ogg", ".m4a", ".aac", ".opus"] } }] });
        add(await Promise.all(handles.map(async (handle) => ({ name: handle.name, handle, size: (await handle.getFile()).size }))));
      } else $(folder ? "master-folder-input" : "master-file-input").click();
    } catch (error) {
      if (error.name !== "AbortError") toast(error.message, "error");
    }
  }

  $("master-files").addEventListener("click", () => void pick(false));
  $("master-folder").addEventListener("click", () => void pick(true));
  $("master-library").addEventListener("pointerdown", fillLibrarySelect);
  $("master-library").addEventListener("focus", fillLibrarySelect);
  $("master-replace").addEventListener("change", () => {
    if (replacing()) {
      state.copyFormat = $("master-format").value;
      $("master-format").value = "keep";
    } else if (state.copyFormat) $("master-format").value = state.copyFormat;
    controls();
  });
  for (const id of ["master-file-input", "master-folder-input"]) {
    $(id).addEventListener("change", () => {
      const files = Array.from($(id).files ?? []);
      $(id).value = "";
      add(fromFiles(files));
    });
  }
  $("master-library-add").addEventListener("click", () => { if ($("master-library").value) void addCollection($("master-library").value); });
  $("master-output").addEventListener("click", () => void chooseOutput());
  $("master-open-output").addEventListener("click", () => {
    const native = window.pywebview?.api?.open_folder;
    if (typeof native === "function" && state.outputPath) native(state.outputPath).catch((error) => toast("Не удалось открыть папку: " + error.message, "error"));
  });
  $("master-analyze").addEventListener("click", () => void run(true));
  $("master-start").addEventListener("click", () => void run(false));
  $("master-stop").addEventListener("click", () => { state.stopping = true; controls(); toast("Остановлено: треки, которые уже обрабатываются, будут доделаны.", "warning"); });
  $("master-clear").addEventListener("click", () => { state.items.forEach(discard); state.items = []; state.selected = null; render(); });
  for (const id of ["master-target", "master-format", "master-pitch", "master-replace"]) {
    $(id).addEventListener("change", () => {
      saveSettings();
      for (const item of state.items) {
        if (item.state !== "ready") continue;
        if ((id === "master-replace" || id === "master-format") && item.previewFormat === outputFormat(item)) continue;
        discard(item);
        item.preview = item.after = item.before = item.digest = item.report = null;
        item.state = "queued";
      }
      render();
    });
  }
  $("master-rows").addEventListener("click", (event) => {
    const remove = event.target.closest("[data-master-remove]");
    if (remove && !state.running) {
      discard(state.items.find(item => item.id === Number(remove.dataset.masterRemove)));
      state.items = state.items.filter((item) => item.id !== Number(remove.dataset.masterRemove) || item.state === "busy");
      if (Number(remove.dataset.masterRemove) === state.selected) state.selected = null;
      render();
      return;
    }
    const row = event.target.closest("[data-master-id]");
    if (row) {
      state.selected = Number(row.dataset.masterId);
      $("master-rows").querySelector(".is-selected")?.classList.remove("is-selected");
      row.classList.add("is-selected");
      drawWaves();
    }
  });
  new ResizeObserver(() => { if (dialog.open) drawWaves(); }).observe($("master-wave-after"));
}
