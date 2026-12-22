// "Аудио-конвертер" window: queue of WAV / AIFF / FLAC files -> new bit depth and sample rate (ffmpeg on the local server:
// high-quality resampling, TPDF dither when the depth goes down), written into a folder the user picks. Tags are kept.
import { describeFormat, fileExtension, formatMatchesFilter, isAlreadyInTargetFormat, isConvertibleInput, readAudioFormat, stripAudioExtensions } from "./audio-format.js";
import { isSupportedAudioFile } from "./audio-formats.js";
import { CHIP_TIPS, OPTION_TIPS, TIPS, describeOptions } from "./converter-tips.js";
import { collectDroppedEntries } from "./dropped-files.js";
import { fetchDesktopAudioPrefix } from "./desktop-audio-import.js";

const FILTERS = [
  ["all", "Все"], ["bits-16", "16-bit"], ["bits-24", "24-bit"], ["bits-32", "32-bit"],
  ["rate-44100", "44.1 kHz"], ["rate-48000", "48 kHz"], ["rate-other", "Другие kHz"], ["lossy", "MP3 и др."]
];
const SCAN_ROW_LIMIT = 300;
const LOUPE = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M8.5 14a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Zm4 0 4 4"/></svg>';
const FIND_TIP = "Показать файл в Finder";

// The DJ base set in the program's settings is read from the saved index and loaded through the local server (no folder permission needed):
// `base` = { path(), folders(), files(folder), loadFile(entry), readFormat(entry) } -- see main.js.
export function initAudioConverter({ toast, escapeHtml, confirmAction, findInExplorer, getLibraryFolders, ensureLibraryAccess, listFolderFiles, base }) {
  const $ = (id) => document.getElementById(id);
  const state = { queue: [], scan: [], filter: "all", search: "", picked: new Set(), outputDir: null, outputPath: "", running: false, request: null, nextId: 1 };

  const targetBits = () => Number($("conv-bits").value);
  const targetRate = () => Number($("conv-rate").value);
  const itemKey = (item) => item.sourcePath ? "path|" + item.sourcePath.toLowerCase() : [item.folder ?? "", item.name, item.size].join("|");
  const desktopApi = () => window.pywebview?.api;
  // a desktop file: only its header is read (a few hundred kilobytes), the local server converts it straight from disk
  const readDesktopFormat = async (entry) => readAudioFormat(await fetchDesktopAudioPrefix(entry, 512 * 1024));
  const folderOfPath = (path) => String(path || "").replace(/[\\/][^\\/]*$/, "");
  const fromDesktopRecord = (record) => ({ name: record.name, size: Number(record.size) || 0, token: record.token, sourcePath: record.sourcePath, type: record.type,
    folder: folderOfPath(record.sourcePath) });
  const isConvertible = isConvertibleInput;
  const outputFormat = () => $("conv-format").value;
  // the extension the result gets: the chosen format, or the file's own container (anything but WAV / AIFF / FLAC becomes WAV)
  const targetExtension = (item) => {
    const chosen = outputFormat();
    if (chosen !== "keep") return chosen;
    const own = fileExtension(item.name);
    return ["wav", "aif", "aiff", "flac"].includes(own) ? own : "wav";
  };
  const outputName = (item) => (targetExtension(item) === fileExtension(item.name) ? item.name : stripAudioExtensions(item.name) + "." + targetExtension(item));
  const baseReady = () => Boolean(base?.path());
  const ALL_BASE = "*";

  function renderQueue() {
    $("conv-queue").innerHTML = state.queue.length ? state.queue.map((item) => (
      '<li class="conv-item" data-conv-id="' + item.id + '" data-state="' + item.state + '">'
      + '<div class="conv-item-main"><strong title="' + escapeHtml(item.name) + '">' + escapeHtml(item.name) + "</strong>"
      + "<small>" + escapeHtml(item.format || !item.djEntry ? describeFormat(item.format) : "Формат прочитается при конвертации") + (item.folder ? " · " + escapeHtml(item.folder) : "") + "</small></div>"
      + '<progress max="1" value="' + item.progress + '"></progress><span class="conv-note">' + escapeHtml(item.note) + "</span>"
      + '<button class="button-icon small-icon conv-find" type="button" data-conv-find-queue="' + item.id + '" data-tip="' + FIND_TIP + '" aria-label="Показать файл в Finder">' + LOUPE + "</button>"
      + '<button class="button-icon small-icon" type="button" data-conv-remove="' + item.id + '" aria-label="Убрать из очереди" data-tip="Убрать из очереди. Файл на диске не затрагивается."'
      + (item.state === "busy" ? " disabled" : "") + '><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button></li>'
    )).join("") : '<li class="conv-empty">Очередь пуста. Перетащи файлы, добавь их кнопкой или выбери из диджейской папки.</li>';
    $("conv-queue-count").textContent = state.queue.length + (state.queue.length === 1 ? " файл" : " файлов");
    $("conv-start").disabled = state.running || !state.queue.some((item) => item.state === "queued" || item.state === "error");
    $("conv-stop").disabled = !state.running;
    $("conv-clear").disabled = state.running || !state.queue.length;
  }

  function paintItem(item) {
    const row = $("conv-queue").querySelector('[data-conv-id="' + item.id + '"]');
    if (!row) return renderQueue();
    row.dataset.state = item.state;
    row.querySelector("progress").value = item.progress;
    row.querySelector(".conv-note").textContent = item.note;
    row.querySelector("[data-conv-remove]").disabled = item.state === "busy";
    return undefined;
  }

  async function addToQueue(entries) {
    let skipped = 0;
    const known = new Set(state.queue.map(itemKey));
    for (const entry of entries) {
      if (!isConvertible(entry.name)) {
        skipped += 1;
        continue;
      }
      // a file of the DJ base is not read now (it may be hundreds of megabytes): it is loaded from the local server when its turn comes
      const file = entry.djEntry || entry.token ? null : entry.file ?? await entry.handle.getFile();
      const format = entry.format ?? (entry.djEntry ? null : entry.token ? await readDesktopFormat(entry).catch(() => null) : await readAudioFormat(file));
      const item = { id: state.nextId++, name: entry.name, size: entry.djEntry || entry.token ? Number(entry.size) || 0 : file.size, folder: entry.folder ?? "", djEntry: entry.djEntry ?? null,
        file: entry.handle || entry.djEntry || entry.token ? null : entry.file ?? null, handle: entry.handle ?? null, token: entry.token ?? null, sourcePath: entry.sourcePath ?? "",
        type: entry.type ?? "", format, state: "queued", progress: 0, note: "", fromLibrary: entry.library === true };
      if (known.has(itemKey(item))) continue;
      known.add(itemKey(item));
      state.queue.push(item);
    }
    renderQueue();
    if (skipped) toast("Пропущено файлов, которые не похожи на аудио: " + skipped + ".", "warning");
  }

  async function scanLibrary() {
    const fromBase = baseReady();
    if (!fromBase && !await ensureLibraryAccess()) {
      toast("Сначала укажи папку DJ-базы в настройках (или выбери папку DJ-библиотеки и разреши доступ к ней).", "warning");
      return;
    }
    const files = [];
    if (fromBase) {
      files.push(...base.files(null, { everything: true }));
    } else {
      const folders = getLibraryFolders().filter((folder) => folder.fileCount > 0);
      for (const folder of folders) {
        try {
          for (const file of await listFolderFiles(folder.path)) if (isSupportedAudioFile({ name: file.name })) files.push(file);
        } catch {
          // a folder that cannot be read is skipped, the rest of the library still counts
        }
      }
    }
    state.scan = [];
    state.picked = new Set();
    $("conv-scan").disabled = true;
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const file = files[next++];
        if (file.djEntry) {
          const format = await base.readFormat(file.djEntry).catch(() => null);
          state.scan.push({ library: true, key: file.folder + "/" + file.name, name: file.name, folder: file.folder, djEntry: file.djEntry, size: Number(file.size) || 0, format });
        } else {
          const real = await file.handle.getFile().catch(() => null);
          if (real) state.scan.push({ library: true, key: file.folder + "/" + file.name, name: file.name, folder: file.folder, handle: file.handle, size: real.size, format: await readAudioFormat(real) });
        }
        if (next % 25 === 0 || next === files.length) $("conv-scan-status").textContent = "Читаю заголовки: " + Math.min(next, files.length) + " из " + files.length;
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    $("conv-scan").disabled = false;
    $("conv-scan-status").textContent = "Просканировано файлов: " + state.scan.length;
    renderScan();
  }

  // A typed search is a plain search over the whole library (the format chips are ignored); with an empty box the chips filter the list.
  const shownScan = () => {
    const words = state.search.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return state.scan.filter((entry) => formatMatchesFilter(entry.format, state.filter));
    return state.scan.filter((entry) => words.every((word) => (entry.folder + " " + entry.name).toLowerCase().includes(word)));
  };

  function updatePickButtons() {
    const shown = shownScan().filter((entry) => isConvertible(entry.name));
    $("conv-pick-all").disabled = !shown.length;
    $("conv-pick-all").textContent = shown.length && shown.every((entry) => state.picked.has(entry.key)) ? "Снять отметки" : "Отметить все показанные";
    $("conv-add-picked").disabled = !state.picked.size;
    $("conv-add-picked").textContent = "Добавить отмеченные в очередь · " + state.picked.size;
  }

  function renderScan() {
    $("conv-filters").innerHTML = FILTERS.map(([id, label]) => {
      const count = state.scan.filter((entry) => formatMatchesFilter(entry.format, id)).length;
      return '<button type="button" class="conv-chip' + (state.filter === id && !state.search.trim() ? " is-active" : "") + '" data-conv-filter="' + id + '" data-tip="' + escapeHtml(CHIP_TIPS[id]) + '">' + label + " <b>" + count + "</b></button>";
    }).join("");
    const shown = shownScan();
    $("conv-scan-list").innerHTML = shown.slice(0, SCAN_ROW_LIMIT).map((entry) => (
      '<li><label><input type="checkbox" data-conv-pick="' + escapeHtml(entry.key) + '"' + (state.picked.has(entry.key) ? " checked" : "")
      + (isConvertible(entry.name) ? "" : " disabled") + '><span title="' + escapeHtml(entry.folder + "/" + entry.name) + '">' + escapeHtml(entry.name)
      + "</span></label><small>" + escapeHtml(describeFormat(entry.format)) + "</small>"
      + '<button class="button-icon small-icon conv-find" type="button" data-conv-find="' + escapeHtml(entry.key) + '" data-tip="' + FIND_TIP + '" aria-label="Показать файл в Finder">' + LOUPE + "</button></li>"
    )).join("") + (shown.length > SCAN_ROW_LIMIT ? '<li class="conv-empty">Показаны первые ' + SCAN_ROW_LIMIT + " из " + shown.length + ". Уточни поиск или отметь все показанные.</li>" : "");
    updatePickButtons();
  }

  function postForConversion(item, file, bits, rate, onProgress) {
    return new Promise((resolve, reject) => {
      const query = new URLSearchParams({ bits, rate, dither: $("conv-dither").value, format: targetExtension(item) });
      if ($("conv-restore").value !== "off") query.set("restore", $("conv-restore").value);
      if (targetExtension(item) === "mp3") {
        query.set("mp3", $("conv-mp3").value);
        if (item.format?.container === "mp3") query.set("source_mp3", "1");
      }
      // a file of the DJ base is replaced by the local server: the result takes its place, a changed format removes the original
      if (item.token) query.set("source", item.token);
      if ($("conv-replace").checked && item.djEntry) query.set("replace_base", item.djEntry.path);
      else if ($("conv-replace").checked && item.token) query.set("replace_source", "1");
      else if (state.outputPath && !$("conv-replace").checked) {
        query.set("output_dir", state.outputPath);
        query.set("name", outputName(item));
      }
      if (item.format?.bitDepth) query.set("source_bits", item.format.bitDepth);
      if (item.format?.sampleRate) query.set("source_rate", item.format.sampleRate);
      if (item.format?.float) query.set("source_float", "1");
      const request = new XMLHttpRequest();
      state.request = request;
      request.open("POST", "/api/audio/convert?" + query);
      if (!item.token) request.setRequestHeader("X-Audio-Extension", fileExtension(item.name));
      request.responseType = "blob";
      let creep = null;
      const stopCreep = () => { if (creep) window.clearInterval(creep); creep = null; };
      request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(0.02 + 0.38 * event.loaded / event.total, "загрузка"); };
      request.upload.onload = () => {
        onProgress(0.4, "конвертация");
        creep = window.setInterval(() => { item.progress = Math.min(0.68, item.progress + 0.01); paintItem(item); }, 400);
      };
      request.onprogress = (event) => { stopCreep(); if (event.lengthComputable) onProgress(0.7 + 0.25 * event.loaded / event.total, "получение"); };
      request.onerror = () => { stopCreep(); reject(new Error("Нет связи с локальным сервером.")); };
      request.onabort = () => { stopCreep(); reject(new DOMException("stopped", "AbortError")); };
      request.onload = async () => {
        stopCreep();
        if (request.status === 200) {
          const header = request.getResponseHeader("X-Restore-Cutoff");
          item.ai = header === "ai";
          item.cutoff = Number(header) || 0;
          resolve(request.response);
          return;
        }
        const message = await request.response.text().then((body) => JSON.parse(body).error).catch(() => "");
        reject(new Error(message || "Сервер вернул ошибку " + request.status + "."));
      };
      request.send(item.token ? null : file);
    });
  }

  async function uniqueName(directory, name) {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    for (let copy = 1; ; copy += 1) {
      const candidate = copy === 1 ? name : stem + " (" + copy + ")" + extension;
      try {
        await directory.getFileHandle(candidate);
      } catch (error) {
        if (error?.name === "NotFoundError") return candidate;
        throw error;
      }
    }
  }

  async function convertItem(item) {
    item.convertedPath = "";
    const bits = targetBits();
    const rate = targetRate();
    const target = targetExtension(item);
    if (target === "flac" && bits === 32) throw new Error("FLAC не поддерживает 32 бита: выбери 16 или 24.");
    if (target === "mp3" && rate > 48000) throw new Error("MP3 поддерживает только 44.1 и 48 kHz.");
    const replace = $("conv-replace").checked;
    const newFormat = target !== fileExtension(item.name);
    if (replace && !item.handle && !item.djEntry && !item.token) throw new Error("Программа не знает, где лежит этот файл, поэтому не может его заменить: добавь его кнопкой «Добавить файлы», «Добавить папку» или перетаскиванием в окно.");
    if (replace && newFormat && item.handle && typeof item.handle.move !== "function") throw new Error("Этот браузер не умеет переименовать файл: сними «Заменять исходные файлы» и выбери папку.");
    const loadFile = async () => (item.djEntry ? base.loadFile(item.djEntry) : item.handle ? item.handle.getFile() : item.file);
    let file = null;
    if (!item.format) {
      // format not known yet (a file of the DJ base, or a desktop file): read it from the real file before deciding
      item.note = "читаю файл";
      paintItem(item);
      if (item.token) item.format = await readDesktopFormat(item);
      else {
        file = await loadFile();
        item.format = await readAudioFormat(file);
      }
    }
    if (target === fileExtension(item.name) && target !== "mp3" && isAlreadyInTargetFormat(item.format, bits, rate)) {
      item.state = "skip";
      item.progress = 1;
      item.note = "уже в нужном формате";
      return;
    }
    if (!item.token) file ??= await loadFile();
    const blob = await postForConversion(item, file, bits, rate, (progress, note) => { item.progress = progress; item.note = note; paintItem(item); });
    item.note = "запись";
    paintItem(item);
    if (replace && item.djEntry) {
      const answer = JSON.parse(await blob.text());
      item.djEntry = answer.entry;
      item.name = answer.saved;
      item.cutoff = answer.cutoff || 0;
      item.ai = answer.ai === true;
      item.format = null;
      state.baseChanged = true;
      item.state = "done";
      item.progress = 1;
      item.note = (newFormat ? "исходник удалён, создан «" + answer.saved + "»" : "исходник заменён") + restoreNote(item);
      return;
    }
    if (replace && item.token) {
      // the local server put the result in place of the original, in the original's own folder (a changed format: original to the Recycle Bin)
      const answer = JSON.parse(await blob.text());
      Object.assign(item, { name: answer.saved, sourcePath: answer.sourcePath, token: answer.token, size: Number(answer.size) || item.size, cutoff: answer.cutoff || 0, ai: answer.ai === true });
      item.format = await readDesktopFormat(item).catch(() => null);
      item.state = "done";
      item.progress = 1;
      item.note = (newFormat ? "создан «" + answer.saved + "», исходник в Корзине" : "исходник заменён") + restoreNote(item);
      return;
    }
    if (replace) {
      // the converted copy is complete in memory; createWritable swaps it in only when closed, so a failure leaves the original intact
      if (await item.handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("Нет разрешения на запись в исходный файл.");
      const writer = await item.handle.createWritable();
      await writer.write(blob);
      await writer.close();
      if (newFormat) {
        // the new contents get the name of their format: the original under its old extension no longer exists
        const name = item.name.replace(/\.[^.]+$/, "") + "." + target;
        await item.handle.move(name);
        item.name = name;
      }
      item.format = await readAudioFormat(await item.handle.getFile());
      item.state = "done";
      item.progress = 1;
      item.note = newFormat ? "исходник удалён, создан «" + item.name + "»" : "исходник заменён";
      return;
    }
    if (state.outputPath) {
      // the server already saved the file into the folder chosen with the native dialog
      const answer = JSON.parse(await blob.text());
      const name = answer.saved;
      item.convertedPath = answer.outputPath || "";
      item.cutoff = answer.cutoff || 0;
      item.ai = answer.ai === true;
      item.state = "done";
      item.progress = 1;
      item.note = (name === outputName(item) ? "готово" : "готово как «" + name + "»") + restoreNote(item);
      return;
    }
    const wanted = outputName(item);
    const name = await uniqueName(state.outputDir, wanted);
    const handle = await state.outputDir.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    await writer.write(blob);
    await writer.close();
    item.state = "done";
    item.progress = 1;
    item.note = (name === wanted ? "готово" : "готово как «" + name + "»") + restoreNote(item);
  }

  // what the spectral recovery did, for the queue line
  function restoreNote(item) {
    if ($("conv-restore").value === "off") return "";
    if (item.ai) return ", восстановлено ИИ";
    return item.cutoff ? ", спектр дорисован выше " + (item.cutoff / 1000).toFixed(1) + " kHz" : ", спектр полный: восстановление не нужно";
  }

  async function run() {
    const replace = $("conv-replace").checked;
    if (!replace && !state.outputDir && !state.outputPath) {
      toast("Сначала выбери папку для сохранения сконвертированных файлов.", "warning");
      return;
    }
    if (replace && !await confirmAction("Исходные файлы в очереди будут заменены сконвертированными. Вернуть их будет нельзя. Продолжить?", "Заменить исходники", { destructive: true, title: "Заменить исходные файлы" })) return;
    state.running = true;
    let done = 0;
    let failed = 0;
    renderQueue();
    for (const item of state.queue.filter((entry) => entry.state === "queued" || entry.state === "error")) {
      if (!state.running) break;
      item.state = "busy";
      item.progress = 0.02;
      item.note = "";
      paintItem(item);
      try {
        await convertItem(item);
        if (item.state === "done") done += 1;
      } catch (error) {
        if (error?.name === "AbortError") {
          item.state = "queued";
          item.progress = 0;
          item.note = "остановлено";
          break;
        }
        item.state = "error";
        item.progress = 0;
        item.note = error.message;
        failed += 1;
      }
      paintItem(item);
    }
    state.running = false;
    state.request = null;
    if (state.baseChanged) {
      state.baseChanged = false;
      base.changed?.(); // files of the base were replaced: the app reads the base again
    }
    renderQueue();
    toast("Конвертация завершена: готово " + done + (failed ? ", с ошибкой " + failed : "") + ".", failed ? "warning" : "");
  }

  async function pickOutputFolder() {
    try {
      const native = window.pywebview?.api?.choose_output_folder;
      if (typeof native === "function") {
        const path = await native();
        if (!path) return;
        state.outputPath = path;
        state.outputDir = null;
        $("conv-output-name").textContent = path;
        return;
      }
      state.outputDir = await window.showDirectoryPicker({ mode: "readwrite", id: "converter-output" });
      state.outputPath = "";
      $("conv-output-name").textContent = state.outputDir.name;
    } catch (error) {
      if (error?.name !== "AbortError") toast("Не удалось открыть папку: " + error.message, "error");
    }
  }

  function fillFolderSelect() {
    const select = $("conv-folder");
    if (baseReady()) {
      const folders = base.folders();
      $("conv-base-status").textContent = "Папка базы: " + base.path();
      select.innerHTML = (folders.length ? '<option value="' + ALL_BASE + '">Вся база (' + folders.reduce((sum, folder) => sum + folder.fileCount, 0) + ")</option>" : "")
        + folders.map((folder) => '<option value="' + escapeHtml(folder.path) + '">' + escapeHtml(folder.path) + " (" + folder.fileCount + ")</option>").join("")
        || '<option value="">В базе нет папок</option>';
      return;
    }
    $("conv-base-status").textContent = "Папка DJ-базы не указана. Укажи её в «Настройках»: тогда файлы базы можно добавлять сюда.";
    select.innerHTML = getLibraryFolders().map((folder) => '<option value="' + escapeHtml(folder.path) + '">' + escapeHtml(folder.path) + " (" + folder.fileCount + ")</option>").join("")
      || '<option value="">Папка не выбрана</option>';
  }

  function open() {
    fillFolderSelect();
    renderQueue();
    renderScan();
    if (!$("conv-dialog").open) $("conv-dialog").showModal();
  }

  const guard = (action) => async (...args) => {
    try {
      await action(...args);
    } catch (error) {
      toast("Конвертер: " + error.message, "error");
    }
  };

  // Hover explanations: one tooltip inside the dialog (a body-level one would sit behind the modal), plus a live hint under each select.
  function setupTips() {
    const dialog = $("conv-dialog");
    const tip = document.createElement("div");
    tip.className = "conv-tip";
    tip.hidden = true;
    dialog.append(tip);
    for (const [id, text] of Object.entries(TIPS)) if ($(id) && id !== "open-converter") $(id).dataset.tip = text;
    $("open-converter").title = TIPS["open-converter"];
    for (const id of Object.keys(OPTION_TIPS)) {
      const select = $(id);
      select.dataset.tip = describeOptions(id);
      for (const option of select.options) option.title = OPTION_TIPS[id].options[option.value]?.[1] ?? "";
      const hint = document.createElement("small");
      hint.className = "conv-hint";
      select.closest("label").append(hint);
      const update = () => { hint.textContent = hint.title = OPTION_TIPS[id].options[select.value]?.[1] ?? ""; };  // the line is cut at two rows: the whole text on hover
      select.addEventListener("change", update);
      update();
    }
    let timer = 0;
    const hide = () => { window.clearTimeout(timer); tip.hidden = true; };
    const show = (target) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // the list hints are put together in the current language at the moment they are shown
        tip.textContent = OPTION_TIPS[target.id] ? describeOptions(target.id) : target.dataset.tip;
        tip.hidden = false;
        // Placed inside the dialog's own box: the dialog's backdrop blur makes it the reference for the tooltip, so screen coordinates
        // put the tooltip below the window, which then grew a scroll bar and jumped. Kept within the visible part of the dialog.
        const box = target.getBoundingClientRect();
        const frame = dialog.getBoundingClientRect();
        const size = tip.getBoundingClientRect();
        const left = Math.max(frame.left + 10, Math.min(box.left, frame.right - size.width - 10));
        const below = box.bottom + 8 + size.height <= frame.bottom - 10;
        const top = below ? box.bottom + 8 : Math.max(frame.top + 10, box.top - size.height - 8);
        tip.style.left = left - frame.left + dialog.scrollLeft - dialog.clientLeft + "px";
        tip.style.top = top - frame.top + dialog.scrollTop - dialog.clientTop + "px";
      }, 350);
    };
    dialog.addEventListener("pointerover", (event) => {
      const target = event.target.closest?.("[data-tip]");
      if (target) show(target);
      else hide();
    });
    dialog.addEventListener("pointerleave", hide);
    dialog.addEventListener("pointerdown", hide);
    dialog.addEventListener("focusin", (event) => { const target = event.target.closest?.("[data-tip]"); if (target) show(target); });
    dialog.addEventListener("focusout", hide);
    dialog.addEventListener("close", hide);
  }
  setupTips();

  $("open-converter").addEventListener("click", open);
  $("conv-close").addEventListener("click", () => { if (!state.running) $("conv-dialog").close(); else toast("Сначала останови конвертацию.", "warning"); });
  $("conv-dialog").addEventListener("cancel", (event) => { if (state.running) event.preventDefault(); });
  $("conv-file-button").addEventListener("click", guard(async () => {
    if (typeof desktopApi()?.choose_audio_files === "function") {
      const records = await desktopApi().choose_audio_files();
      if (records?.length) await addToQueue(records.map(fromDesktopRecord));
      return;
    }
    if (typeof window.showOpenFilePicker !== "function") {
      $("conv-file-input").click();
      return;
    }
    try {
      const handles = await window.showOpenFilePicker({ multiple: true, types: [{ description: "Аудио", accept: { "audio/*": [".wav", ".aif", ".aiff", ".flac", ".mp3", ".mpeg", ".mpga", ".mp2", ".ogg", ".oga", ".opus", ".m4a", ".aac", ".wma", ".wv", ".ape", ".amr", ".caf", ".mka"] } }] });
      await addToQueue(handles.map((handle) => ({ handle, name: handle.name })));
    } catch (error) {
      if (error?.name !== "AbortError") throw error;
    }
  }));
  $("conv-file-input").addEventListener("change", guard(async () => {
    const files = Array.from($("conv-file-input").files ?? []);
    $("conv-file-input").value = "";
    await addToQueue(files.map((file) => ({ file, name: file.name })));
  }));
  const drop = $("conv-drop");
  drop.addEventListener("dragover", (event) => { event.preventDefault(); drop.classList.add("is-over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
  drop.addEventListener("drop", guard(async (event) => {
    event.preventDefault();
    drop.classList.remove("is-over");
    // the desktop app learns the dropped files' full paths from WebView2, only during the drop itself
    const withPaths = typeof window.chrome?.webview?.postMessageWithAdditionalObjects === "function" && typeof desktopApi()?.dropped_audio_records === "function";
    if (withPaths) window.chrome.webview.postMessageWithAdditionalObjects("FilesDropped", event.dataTransfer.files);
    const entries = await collectDroppedEntries(event.dataTransfer); // everything is read at once: a drop's data is gone after the first wait
    if (withPaths) {
      const records = await desktopApi().dropped_audio_records().catch(() => []);
      const taken = new Set();
      for (const entry of entries) {
        const size = entry.file?.size ?? (await entry.handle?.getFile().catch(() => null))?.size;
        const record = records.find((candidate) => !taken.has(candidate.token) && candidate.name === entry.name && Number(candidate.size) === size);
        if (record) {
          taken.add(record.token);
          Object.assign(entry, fromDesktopRecord(record), { file: null, handle: null });
        }
      }
    }
    await addToQueue(entries);
  }));
  $("conv-folder-button").addEventListener("click", guard(async () => {
    if (typeof desktopApi()?.choose_audio_folder === "function") {
      const records = await desktopApi().choose_audio_folder();
      const audio = (records ?? []).filter((record) => isConvertible(record.name));
      if (!audio.length) {
        if (records) toast("В выбранной папке нет аудиофайлов.", "warning");
        return;
      }
      await addToQueue(audio.map(fromDesktopRecord));
      toast("Добавлено в очередь файлов: " + audio.length + ".");
      return;
    }
    $("conv-folder-input").click();
  }));
  $("conv-folder-input").addEventListener("change", guard(async () => {
    const files = Array.from($("conv-folder-input").files ?? []);
    $("conv-folder-input").value = "";
    const audio = files.filter((file) => isConvertible(file.name));
    if (!audio.length) {
      toast(files.length ? "В выбранной папке нет аудиофайлов." : "Папка пуста.", "warning");
      return;
    }
    const folderOf = (file) => String(file.webkitRelativePath || "").split("/").slice(0, -1).join("/");
    await addToQueue(audio.map((file) => ({ file, name: file.name, folder: folderOf(file) })));
    toast("Добавлено в очередь файлов: " + audio.length + ".");
  }));
  $("conv-add-folder").addEventListener("click", guard(async () => {
    if (baseReady()) {
      const wanted = $("conv-folder").value;
      if (!wanted) {
        toast("В базе нет папок. Обнови базу в настройках.", "warning");
        return;
      }
      const files = base.files(wanted === ALL_BASE ? null : wanted).map((file) => ({ ...file, library: true }));
      if (!files.length) {
        toast("В этой папке нет WAV, AIFF или FLAC.", "warning");
        return;
      }
      await addToQueue(files);
      toast("Добавлено в очередь файлов: " + files.length + ".");
      return;
    }
    if (!$("conv-folder").value || !await ensureLibraryAccess()) {
      toast("Укажи папку DJ-базы в настройках или выбери папку DJ-библиотеки и разреши доступ к ней.", "warning");
      return;
    }
    await addToQueue((await listFolderFiles($("conv-folder").value)).map((file) => ({ ...file, library: true })));
  }));
  $("conv-scan").addEventListener("click", guard(scanLibrary));
  $("conv-filters").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-conv-filter]");
    if (!chip) return;
    state.filter = chip.dataset.convFilter;
    renderScan();
  });
  $("conv-search").addEventListener("input", guard(async () => {
    state.search = $("conv-search").value;
    if (state.search.trim() && !state.scan.length && !$("conv-scan").disabled) await scanLibrary();
    renderScan();
  }));
  $("conv-scan-list").addEventListener("change", (event) => {
    const box = event.target.closest("[data-conv-pick]");
    if (!box) return;
    if (box.checked) state.picked.add(box.dataset.convPick);
    else state.picked.delete(box.dataset.convPick);
    updatePickButtons();
  });
  $("conv-scan-list").addEventListener("click", (event) => {
    const find = event.target.closest("[data-conv-find]");
    const entry = find && state.scan.find((item) => item.key === find.dataset.convFind);
    if (entry) void findInExplorer(entry.name, { size: entry.size, relativePath: entry.folder + "/" + entry.name });
  });
  $("conv-pick-all").addEventListener("click", () => {
    const shown = shownScan().filter((entry) => isConvertible(entry.name));
    const all = shown.every((entry) => state.picked.has(entry.key));
    for (const entry of shown) {
      if (all) state.picked.delete(entry.key);
      else state.picked.add(entry.key);
    }
    renderScan();
  });
  $("conv-add-picked").addEventListener("click", guard(async () => {
    await addToQueue(state.scan.filter((entry) => state.picked.has(entry.key)));
    state.picked = new Set();
    renderScan();
  }));
  // MP3 has no bit depth, dither or Hi-Res rates; FLAC has no 32 bit; replacing in place needs the same container
  const syncFormat = () => {
    const format = outputFormat();
    const mp3 = format === "mp3";
    $("conv-mp3").disabled = !mp3;  // always in its place, active only for an MP3 result (the settings do not jump when the format changes)
    $("conv-mp3-field").classList.toggle("is-off", !mp3);
    $("conv-bits").disabled = mp3;
    $("conv-dither").disabled = mp3;
    for (const option of $("conv-rate").options) option.disabled = mp3 && Number(option.value) > 48000;
    if (mp3 && Number($("conv-rate").value) > 48000) $("conv-rate").value = "0";
    $("conv-bits").querySelector('option[value="32"]').disabled = format === "flac";
    if (format === "flac" && $("conv-bits").value === "32") $("conv-bits").value = "24";
  };
  $("conv-format").addEventListener("change", () => { syncFormat(); autoDither(); });
  syncFormat();
  // The dither follows the bit depth: the program picks the fitting one and says so; the person may still choose another.
  // 16 bit at 44.1 / 48 kHz: gentle noise shaping (the shaping filters are made for these rates); other 16 bit and 24 bit: plain TPDF;
  // 32-bit float keeps every value, so no dither at all.
  const DITHER_LABELS = { tpdf: "Стандартный TPDF", soft: "Мягкий шейпинг шума", strong: "Сильный шейпинг шума" };
  function autoDither() {
    const select = $("conv-dither");
    const note = $("conv-dither-auto");
    if (outputFormat() === "mp3") {
      note.hidden = true;
      return;
    }
    const bits = targetBits();
    const rate = targetRate();
    if (bits === 32) {
      select.value = "tpdf";
      select.disabled = true;
      note.textContent = "32 бита float сохраняют каждое значение, поэтому дизеринг не нужен: программа его отключила.";
    } else {
      const choice = bits === 16 && [0, 44100, 48000].includes(rate) ? "soft" : "tpdf";
      select.disabled = false;
      select.value = choice;
      note.textContent = "Программа автоматически выбрала «" + DITHER_LABELS[choice] + "» для " + bits + " бит" + (rate ? " и " + rate / 1000 + " kHz" : "") + ". Если хотите, можно выбрать другой вариант.";
    }
    select.dispatchEvent(new Event("change"));
    note.hidden = false;
  }
  $("conv-bits").addEventListener("change", autoDither);
  $("conv-rate").addEventListener("change", autoDither);
  $("conv-dither").addEventListener("change", (event) => { if (event.isTrusted) $("conv-dither-auto").hidden = true; });  // the person chose by hand
  autoDither();
  // the AI option is offered only when the model folder (ai-models/apollo) is next to the program
  fetch("/api/ai/status").then((response) => response.json()).then((status) => { $("conv-restore-ai").disabled = !status.restore; }).catch(() => {});
  $("conv-replace").addEventListener("change", () => {
    const replace = $("conv-replace").checked;
    $("conv-output").disabled = replace;
    $("conv-output-name").textContent = replace ? "не нужна: исходные файлы заменяются" : state.outputPath || state.outputDir?.name || "не выбрана";
  });
  $("conv-queue").addEventListener("click", (event) => {
    const find = event.target.closest("[data-conv-find-queue]");
    if (find) {
      const queued = state.queue.find((item) => item.id === Number(find.dataset.convFindQueue));
      if (queued?.convertedPath) {
        void findInExplorer(queued.convertedPath.split("/").pop(), { sourcePath: queued.convertedPath });
      } else if (queued) void findInExplorer(queued.name, { sourcePath: queued.sourcePath, size: queued.size, relativePath: queued.fromLibrary ? queued.folder + "/" + queued.name : "" });
      return;
    }
    const button = event.target.closest("[data-conv-remove]");
    if (!button) return;
    state.queue = state.queue.filter((item) => item.id !== Number(button.dataset.convRemove) || item.state === "busy");
    renderQueue();
  });
  $("conv-clear").addEventListener("click", () => { state.queue = []; renderQueue(); });
  $("conv-output").addEventListener("click", guard(pickOutputFolder));
  $("conv-start").addEventListener("click", guard(run));
  $("conv-stop").addEventListener("click", () => { state.running = false; state.request?.abort(); });
}
