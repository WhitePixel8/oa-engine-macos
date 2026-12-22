// The spectrogram window (like Spek): frequency up, time across, colour = level in dB. The server sends the dB matrix as bytes
// (0 = -120 dB, 255 = 0 dB). Three canvases: the picture itself (it grows with the zoom and scrolls), the frequency axis (stays at the left
// edge) and the colour scale (stays at the right edge). The picture always fits the window at zoom 1 and follows the window when it is resized.
import { onLanguageChange, translate } from "./i18n.js";
import { BASE_COLUMNS, buildPalette, columnsFor, decodeBytes, FREQUENCY_STEPS, formatClock, formatKilohertz, niceTicks, STOPS, TIME_STEPS, ZOOM_STEPS } from "./spectrum-math.js";
import { explainPoint, formatKhz, levelWord, PRESENT_DB, QUALITY_MARKS } from "./spectrum-guide.js";
import { describeQuality, hasCurrentQuality, QUALITY_VERDICTS, requestQualityScan, signText } from "./quality-scan.js";

const MARGIN = { left: 58, right: 92, top: 14, bottom: 34 };
const MAX_AREA = 26e6; // css pixels of one canvas: beyond this the browser would run out of memory, so zooming stops
let paletteCache = null;

/** The spectrogram as an offscreen image (one pixel per matrix cell), drawn scaled onto the visible canvas. */
export function buildSpectrumImage(data) {
  paletteCache ??= buildPalette();
  const palette = paletteCache;
  const image = new ImageData(data.columns, data.bins);
  for (let row = 0; row < data.bins; row += 1) {
    const target = (data.bins - 1 - row) * data.columns; // the matrix runs from low to high frequency, the picture from high to low
    for (let column = 0; column < data.columns; column += 1) {
      const level = data.bytes[row * data.columns + column];
      const at = (target + column) * 4;
      image.data[at] = palette[level * 3];
      image.data[at + 1] = palette[level * 3 + 1];
      image.data[at + 2] = palette[level * 3 + 2];
      image.data[at + 3] = 255;
    }
  }
  const source = document.createElement("canvas");
  source.width = data.columns;
  source.height = data.bins;
  source.getContext("2d").putImageData(image, 0, 0);
  return source;
}

function prepare(canvas, width, height, ratio) {
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  canvas.style.width = width + "px";
  canvas.style.height = height + "px";
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.fillStyle = "#000";
  context.fillRect(0, 0, width, height);
  context.font = "11px Consolas, 'Courier New', monospace";
  return context;
}

/** The picture: image, time axis, the detected cutoff and the quality lines. It is `plotW` x `plotH` plus the top and bottom margins. */
export function paintPlot(canvas, data, source, { plotW, plotH, cutoff, ladder = false, ratio = window.devicePixelRatio || 1 }) {
  const context = prepare(canvas, plotW, MARGIN.top + plotH + MARGIN.bottom, ratio);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, MARGIN.top, plotW, plotH);
  const nyquist = data.rate / 2;
  const yOf = (hertz) => MARGIN.top + plotH - (hertz / nyquist) * plotH;
  context.fillStyle = "#cfd6d0";
  context.strokeStyle = "rgb(255 255 255 / 22%)";
  context.lineWidth = 1;
  context.textAlign = "center";
  context.textBaseline = "top";
  for (const second of niceTicks(data.duration, TIME_STEPS, Math.max(4, Math.floor(plotW / 70)))) {
    const x = Math.min(plotW - 0.5, Math.round((second / data.duration) * plotW) + 0.5);
    context.beginPath();
    context.moveTo(x, MARGIN.top + plotH);
    context.lineTo(x, MARGIN.top + plotH + 4);
    context.stroke();
    context.fillText(formatClock(second), Math.max(14, Math.min(plotW - 14, x)), MARGIN.top + plotH + 7);
  }
  if (cutoff && cutoff < nyquist) {
    const y = Math.round(yOf(cutoff)) + 0.5;
    context.save();
    context.setLineDash([6, 4]);
    context.strokeStyle = "rgb(120 255 190 / 85%)";
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(plotW, y);
    context.stroke();
    context.restore();
    context.fillStyle = "#8dffc4";
    context.textAlign = "left";
    context.textBaseline = "bottom";
    context.fillText(translate("обрезка " + formatKilohertz(Math.round(cutoff / 100) * 100) + " кГц"), 8, y - 3);
  }
  if (ladder) {
    // where each MP3 bitrate usually cuts the sound off: if the picture stops on one of these lines, the file was made from that format
    context.save();
    context.setLineDash([2, 5]);
    context.strokeStyle = "rgb(255 255 255 / 30%)";
    context.fillStyle = "rgb(255 255 255 / 70%)";
    context.textAlign = "right";
    context.textBaseline = "bottom";
    context.font = "10px Consolas, 'Courier New', monospace";
    let lastLabelY = Infinity;
    for (const mark of [...QUALITY_MARKS].reverse()) {
      if (mark.hz >= nyquist) continue;
      const y = Math.round(yOf(mark.hz)) + 0.5;
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(plotW, y);
      context.stroke();
      if (lastLabelY - y >= 12) {
        context.fillText(mark.label, plotW - 6, y - 1);
        lastLabelY = y;
      }
    }
    context.restore();
  }
}

/** The frequency axis; it has the same height as the picture so the marks line up while scrolling. */
export function paintFrequencyAxis(canvas, data, { plotH, ratio = window.devicePixelRatio || 1 }) {
  const context = prepare(canvas, MARGIN.left, MARGIN.top + plotH + MARGIN.bottom, ratio);
  const nyquist = data.rate / 2;
  context.fillStyle = "#cfd6d0";
  context.strokeStyle = "rgb(255 255 255 / 22%)";
  context.textAlign = "right";
  context.textBaseline = "middle";
  for (const hertz of niceTicks(nyquist, FREQUENCY_STEPS, Math.max(6, Math.floor(plotH / 26)))) {
    const y = Math.round(MARGIN.top + plotH - (hertz / nyquist) * plotH) + 0.5;
    context.beginPath();
    context.moveTo(MARGIN.left - 4, y);
    context.lineTo(MARGIN.left, y);
    context.stroke();
    context.fillText(formatKilohertz(hertz) + (hertz === 0 ? "" : "k"), MARGIN.left - 7, y);
  }
}

/** The colour scale. */
export function paintLegend(canvas, { plotH, ratio = window.devicePixelRatio || 1 }) {
  const context = prepare(canvas, MARGIN.right, MARGIN.top + plotH + MARGIN.bottom, ratio);
  const gradient = context.createLinearGradient(0, MARGIN.top + plotH, 0, MARGIN.top);
  for (const [stop, color] of STOPS) gradient.addColorStop(stop, "rgb(" + color.join(",") + ")");
  context.fillStyle = gradient;
  context.fillRect(14, MARGIN.top, 14, plotH);
  context.fillStyle = "#cfd6d0";
  context.textAlign = "left";
  context.textBaseline = "middle";
  for (let decibel = 0; decibel >= -120; decibel -= 20) {
    const y = MARGIN.top + (-decibel / 120) * plotH;
    context.fillText(String(decibel), 34, Math.min(MARGIN.top + plotH - 4, Math.max(MARGIN.top + 4, y)));
  }
  context.fillText("dBFS", 14, MARGIN.top + plotH + 14);
}

/** Level (0-255 byte) that each frequency row reaches in its louder 25% of moments: whether there is sound at that frequency at all. */
export function loudRows({ bins, columns, bytes }) {
  const rows = new Uint8Array(bins);
  const histogram = new Uint32Array(256);
  const target = Math.floor(columns * 0.25);
  for (let row = 0; row < bins; row += 1) {
    histogram.fill(0);
    for (let column = 0; column < columns; column += 1) histogram[bytes[row * columns + column]] += 1;
    let seen = 0;
    let level = 255;
    for (; level > 0; level -= 1) {
      seen += histogram[level];
      if (seen > target) break;
    }
    rows[row] = level;
  }
  return rows;
}

function scrollbarThickness() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;width:60px;height:60px;overflow:scroll";
  document.body.append(probe);
  const size = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return size > 0 ? size : 15;
}

/** Grab any edge or corner of the window and pull: the window resizes, the picture follows (see the ResizeObserver below). */
const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
const MIN_WINDOW = { width: 380, height: 320 };

function addEdgeHandles(dialog) {
  for (const edge of EDGES) {
    // a <button> so the program's window-dragging code leaves it alone
    const handle = document.createElement("button");
    handle.type = "button";
    handle.tabIndex = -1;
    handle.setAttribute("aria-hidden", "true");
    handle.className = "spec-edge spec-edge-" + edge;
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || dialog.classList.contains("is-max")) return;
      event.preventDefault();
      const rect = dialog.getBoundingClientRect();
      // pin the window by its corners so only the grabbed edge moves
      Object.assign(dialog.style, { position: "fixed", margin: "0", transform: "none", inset: "auto", maxWidth: "none", maxHeight: "none",
        left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px" });
      dialog.dataset.windowed = "1";
      const start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add("is-resizing-window");
      const move = (next) => {
        let { left, top, width, height } = start;
        const dx = next.clientX - start.x;
        const dy = next.clientY - start.y;
        if (edge.includes("e")) width = Math.min(window.innerWidth - left, Math.max(MIN_WINDOW.width, start.width + dx));
        if (edge.includes("s")) height = Math.min(window.innerHeight - top, Math.max(MIN_WINDOW.height, start.height + dy));
        if (edge.includes("w")) {
          width = Math.max(MIN_WINDOW.width, start.width - dx);
          left = Math.max(0, start.left + start.width - width);
          width = start.left + start.width - left;
        }
        if (edge.includes("n")) {
          height = Math.max(MIN_WINDOW.height, start.height - dy);
          top = Math.max(0, start.top + start.height - height);
          height = start.top + start.height - top;
        }
        Object.assign(dialog.style, { left: left + "px", top: top + "px", width: width + "px", height: height + "px" });
      };
      const finish = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", finish);
        handle.removeEventListener("pointercancel", finish);
        window.setTimeout(() => document.body.classList.remove("is-resizing-window"), 0);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", finish);
      handle.addEventListener("pointercancel", finish);
    });
    dialog.append(handle);
  }
}

export function initSpectrumView({ post, loadFile, toast, escapeHtml, onResult }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("spec-dialog");
  const canvas = $("spec-canvas");
  const yAxis = $("spec-yaxis");
  const legend = $("spec-legend");
  const scroller = $("spec-scroll");
  const frame = $("spec-frame");
  const state = { track: null, data: null, source: null, plotW: 0, plotH: 0, request: 0, controller: null, zx: 0, zy: 0, loadedColumns: 0, pendingColumns: 0, drag: null };
  let thickness = 15;
  addEdgeHandles(dialog);
  let columnTimer = 0;

  const channel = () => $("spec-channel").value;
  const fftSize = () => Number($("spec-fft").value);

  // ---- geometry --------------------------------------------------------------------------------------------------------------------
  function fitSize() {
    const hasH = state.zx > 0;
    const hasV = state.zy > 0;
    return {
      w: Math.max(160, Math.floor(frame.clientWidth) - (hasV ? thickness : 0) - MARGIN.left - MARGIN.right),
      h: Math.max(120, Math.floor(frame.clientHeight) - (hasH ? thickness : 0) - MARGIN.top - MARGIN.bottom)
    };
  }

  const area = (zx, zy) => {
    const fit = fitSize();
    return (fit.w * ZOOM_STEPS[zx] + MARGIN.left + MARGIN.right) * (fit.h * ZOOM_STEPS[zy] + MARGIN.top + MARGIN.bottom);
  };

  function updateZoomControls() {
    $("spec-zoom-label").textContent = "×" + ZOOM_STEPS[state.zx] + " · ×" + ZOOM_STEPS[state.zy];
    const idle = !state.data;
    $("spec-time-out").disabled = idle || state.zx === 0;
    $("spec-freq-out").disabled = idle || state.zy === 0;
    $("spec-zoom-out").disabled = idle || (state.zx === 0 && state.zy === 0);
    $("spec-time-in").disabled = idle || state.zx >= ZOOM_STEPS.length - 1 || area(state.zx + 1, state.zy) > MAX_AREA;
    $("spec-freq-in").disabled = idle || state.zy >= ZOOM_STEPS.length - 1 || area(state.zx, state.zy + 1) > MAX_AREA;
    $("spec-zoom-in").disabled = idle || $("spec-time-in").disabled || $("spec-freq-in").disabled;
    $("spec-fit").disabled = idle || (state.zx === 0 && state.zy === 0);
    scroller.classList.toggle("can-pan", state.zx > 0 || state.zy > 0);
    scroller.classList.toggle("is-fit", state.zx === 0 && state.zy === 0);
  }

  function paint() {
    if (!state.data) return;
    const fit = fitSize();
    state.plotW = Math.round(fit.w * ZOOM_STEPS[state.zx]);
    state.plotH = Math.round(fit.h * ZOOM_STEPS[state.zy]);
    const quality = hasCurrentQuality(state.track) ? state.track.quality : null;
    paintPlot(canvas, state.data, state.source, {
      plotW: state.plotW, plotH: state.plotH, cutoff: $("spec-marks").checked ? quality?.cutoff : null, ladder: $("spec-ladder").checked
    });
    paintFrequencyAxis(yAxis, state.data, { plotH: state.plotH });
    paintLegend(legend, { plotH: state.plotH });
    $("spec-guide").style.left = MARGIN.left + "px";
    updateZoomControls();
  }

  /** Changes the zoom and keeps the point under `anchor` (client coordinates; the middle of the window when omitted) where it was. */
  function setZoom(zx, zy, anchor) {
    if (!state.data) return;
    zx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, zx));
    zy = Math.max(0, Math.min(ZOOM_STEPS.length - 1, zy));
    if ((zx === state.zx && zy === state.zy) || area(zx, zy) > MAX_AREA) return;
    const box = scroller.getBoundingClientRect();
    const ax = anchor ? anchor.x - box.left : box.width / 2;
    const ay = anchor ? anchor.y - box.top : box.height / 2;
    const fx = state.plotW ? (scroller.scrollLeft + ax - MARGIN.left) / state.plotW : 0.5;
    const fy = state.plotH ? (scroller.scrollTop + ay - MARGIN.top) / state.plotH : 0.5;
    const timeChanged = zx !== state.zx;
    state.zx = zx;
    state.zy = zy;
    paint();
    scroller.scrollLeft = Math.max(0, fx * state.plotW + MARGIN.left - ax);
    scroller.scrollTop = Math.max(0, fy * state.plotH + MARGIN.top - ay);
    if (timeChanged) scheduleFinerColumns();
  }

  // more time zoom asks the server for more columns, so a long track really shows more detail instead of bigger blocks
  function scheduleFinerColumns() {
    window.clearTimeout(columnTimer);
    columnTimer = window.setTimeout(() => {
      const wanted = columnsFor(ZOOM_STEPS[state.zx], state.data?.bins ?? 1025);
      if (state.data && wanted !== state.loadedColumns && wanted !== state.pendingColumns) void load({ columns: wanted, keepView: true });
    }, 350);
  }

  $("spec-zoom-in").addEventListener("click", () => setZoom(state.zx + 1, state.zy + 1));
  $("spec-zoom-out").addEventListener("click", () => setZoom(state.zx - 1, state.zy - 1));
  $("spec-time-in").addEventListener("click", () => setZoom(state.zx + 1, state.zy));
  $("spec-time-out").addEventListener("click", () => setZoom(state.zx - 1, state.zy));
  $("spec-freq-in").addEventListener("click", () => setZoom(state.zx, state.zy + 1));
  $("spec-freq-out").addEventListener("click", () => setZoom(state.zx, state.zy - 1));
  $("spec-fit").addEventListener("click", () => { setZoom(0, 0); scroller.scrollTo(0, 0); });
  $("spec-max").addEventListener("click", () => {
    const maximised = dialog.classList.toggle("is-max");
    $("spec-max").textContent = translate(maximised ? "Свернуть окно" : "На весь экран");
    $("spec-max").setAttribute("aria-pressed", String(maximised));
  });
  // Ctrl + wheel zooms around the pointer; the plain wheel scrolls (Shift + wheel sideways, the browser does that itself)
  scroller.addEventListener("wheel", (event) => {
    if (!event.ctrlKey || !state.data) return;
    event.preventDefault();
    const direction = event.deltaY < 0 ? 1 : -1;
    setZoom(state.zx + direction, state.zy + direction, { x: event.clientX, y: event.clientY });
  }, { passive: false });
  // drag the picture to move around it
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !scroller.classList.contains("can-pan")) return;
    state.drag = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
    canvas.setPointerCapture(event.pointerId);
    scroller.classList.add("is-panning");
    hideTip();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!state.drag) return;
    scroller.scrollLeft = state.drag.left - (event.clientX - state.drag.x);
    scroller.scrollTop = state.drag.top - (event.clientY - state.drag.y);
  });
  const endDrag = () => { state.drag = null; scroller.classList.remove("is-panning"); };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  // ---- verdict and loading ---------------------------------------------------------------------------------------------------------
  function showVerdict() {
    const box = $("spec-verdict");
    const quality = hasCurrentQuality(state.track) ? state.track.quality : null;
    if (!quality) {
      box.dataset.level = "none";
      box.innerHTML = "<strong>Проверка качества…</strong>";
      return;
    }
    const view = describeQuality(state.track);
    const info = QUALITY_VERDICTS[quality.verdict];
    box.dataset.level = view.level;
    const facts = [quality.codec ? quality.codec.toUpperCase() : "", quality.sample_rate ? (quality.sample_rate / 1000) + " kHz" : "",
      quality.bit_depth ? quality.bit_depth + " bit" : "", quality.channels === 2 ? "стерео" : quality.channels === 1 ? "моно" : "",
      quality.file_kbps ? "файл " + quality.file_kbps + " kbit/s" : "", quality.estimated_kbps ? "по спектру ≈ " + quality.estimated_kbps + " kbit/s" : ""].filter(Boolean);
    box.innerHTML = "<strong>" + escapeHtml(info?.text ?? "Результат проверки") + "</strong>"
      + (facts.length ? "<span>" + escapeHtml(facts.join(" · ")) + "</span>" : "")
      + (quality.signs?.length ? "<ul>" + quality.signs.map((sign) => "<li>" + escapeHtml(signText(sign)) + "</li>").join("") + "</ul>" : "");
  }

  async function load({ columns = BASE_COLUMNS, keepView = false } = {}) {
    const track = state.track;
    if (!track) return;
    state.controller?.abort();
    const controller = new AbortController();
    state.controller = controller;
    const ticket = ++state.request;
    state.pendingColumns = columns;
    if (!keepView) {
      state.zx = 0;
      state.zy = 0;
      scroller.scrollTo(0, 0);
    }
    $("spec-status").textContent = keepView ? "Уточняю картинку…" : "Строю спектр…";
    $("spec-status").classList.toggle("is-corner", keepView);
    $("spec-status").hidden = false;
    try {
      const file = await loadFile(track);
      if (!file) throw new Error("Аудиофайл трека недоступен: добавь его в библиотеку заново.");
      const extension = (track.fileName.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || "wav";
      const response = await post("/api/audio/spectrum?channel=" + channel() + "&fft=" + fftSize() + "&columns=" + columns, file, extension, controller.signal);
      const data = await response.json().catch(() => null);
      if (ticket !== state.request) return;
      if (!response.ok || !data || data.error) throw new Error(data?.error || "Сервер вернул ошибку " + response.status + ".");
      state.data = { ...data, bytes: decodeBytes(data.data) };
      state.data.loud = loudRows(state.data);
      state.source = buildSpectrumImage(state.data);
      state.loadedColumns = columns;
      state.pendingColumns = 0;
      $("spec-status").hidden = true;
      $("spec-facts").textContent = "Окно FFT " + data.fft + " · " + (data.rate / 1000) + " kHz · " + formatClock(data.duration);
      paint();
      if (!hasCurrentQuality(track)) {
        const quality = await requestQualityScan(file, extension, { signal: controller.signal, post }).catch(() => null);
        if (ticket !== state.request) return;
        if (quality) {
          track.quality = quality;
          onResult?.(track);
        }
      }
      showVerdict();
      paint();
    } catch (error) {
      if (error?.name === "AbortError" || ticket !== state.request) return;
      state.pendingColumns = 0;
      $("spec-status").textContent = "Не удалось построить спектр: " + error.message;
      $("spec-status").classList.remove("is-corner");
      $("spec-status").hidden = false;
      toast("Не удалось построить спектр: " + error.message, "error");
    }
  }

  function open(track) {
    state.track = track;
    state.data = null;
    state.source = null;
    state.loadedColumns = 0;
    $("spec-title").textContent = "Спектр: " + (track.title || track.fileName);
    $("spec-file").textContent = track.fileName;
    $("spec-facts").textContent = "";
    for (const target of [canvas, yAxis, legend]) {
      target.width = 1;
      target.height = 1;
      target.style.width = "0px";
      target.style.height = "0px";
    }
    showVerdict();
    updateZoomControls();
    if (!dialog.open) dialog.showModal();
    thickness = scrollbarThickness();
    void load();
  }

  $("spec-close").addEventListener("click", () => dialog.close());
  // the close event arrives a moment late: a window opened again in the meantime must keep its own request
  dialog.addEventListener("close", () => { if (dialog.open) return; state.controller?.abort(); state.request += 1; window.clearTimeout(columnTimer); });
  $("spec-channel").addEventListener("change", () => void load({ columns: columnsFor(ZOOM_STEPS[state.zx], 1025), keepView: true }));
  $("spec-fft").addEventListener("change", () => void load({ columns: columnsFor(ZOOM_STEPS[state.zx], fftSize() / 2 + 1), keepView: true }));
  $("spec-marks").addEventListener("change", paint);
  $("spec-ladder").addEventListener("change", paint);
  $("spec-save").addEventListener("click", async () => {
    if (!state.data) return;
    // axis + picture + colour scale side by side, exactly as they are on screen at the current zoom
    const out = document.createElement("canvas");
    out.width = yAxis.width + canvas.width + legend.width;
    out.height = canvas.height;
    const context = out.getContext("2d");
    context.drawImage(yAxis, 0, 0);
    context.drawImage(canvas, yAxis.width, 0);
    context.drawImage(legend, yAxis.width + canvas.width, 0);
    const name = (state.track.fileName.replace(/\.[^.]+$/, "") || "spectrum") + " - spectrum.png";
    if (new URLSearchParams(window.location.search).get("desktop") === "1") {
      const button = $("spec-save");
      button.disabled = true;
      try {
        const png = out.toDataURL("image/png").split(",")[1];
        if (!png) throw new Error("PNG");
        const saved = await window.pywebview.api.save_spectrum_png(name, png);
        if (saved) toast("Сохранено как «" + saved + "»");
      } catch (error) {
        toast(translate("Сохранить PNG") + " — " + error.message, "error");
      } finally {
        button.disabled = false;
      }
      return;
    }
    out.toBlob((blob) => {
      if (!blob) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 4000);
    }, "image/png");
  });

  // ---- tooltips --------------------------------------------------------------------------------------------------------------------
  const tip = $("spec-tip");
  dialog.append(tip); // direct child, outside scrolling or transformed content
  const guide = $("spec-guide");
  const say = (text) => translate(text);
  const line = (className, text) => {
    const node = document.createElement("p");
    node.className = className;
    node.textContent = say(text);
    return node;
  };
  const showTip = (event, nodes) => {
    tip.replaceChildren(...nodes);
    tip.hidden = false;
    // A backdrop filter can make a dialog the containing block for fixed descendants.
    // Measure the actual local origin, including borders, scrolling and CSS transforms.
    tip.style.left = tip.style.top = "0px";
    const bounds = dialog.getBoundingClientRect();
    const origin = tip.getBoundingClientRect();
    const place = (pointer, size, start, end) => {
      const after = pointer + 12;
      const before = pointer - size - 12;
      const target = after + size <= end || before < start ? after : before;
      return Math.max(start, Math.min(target, end - size));
    };
    const left = place(event.clientX, origin.width, Math.max(0, bounds.left) + 6, Math.min(innerWidth, bounds.right) - 6);
    const top = place(event.clientY, origin.height, Math.max(0, bounds.top) + 6, Math.min(innerHeight, bounds.bottom) - 6);
    tip.style.left = (left - origin.left) * dialog.offsetWidth / bounds.width + "px";
    tip.style.top = (top - origin.top) * dialog.offsetHeight / bounds.height + "px";
  };
  function hideTip() { tip.hidden = true; guide.hidden = true; }
  scroller.addEventListener("scroll", hideTip, { passive: true });
  dialog.addEventListener("close", hideTip);
  dialog.addEventListener("pointerdown", hideTip);
  const presentLevel = Math.round(((PRESENT_DB + 120) / 120) * 255);
  const hertzAtY = (y) => Math.max(0, Math.min(state.data.rate / 2, ((MARGIN.top + state.plotH - y) / state.plotH) * (state.data.rate / 2)));

  canvas.addEventListener("mousemove", (event) => {
    if (!state.data || state.drag) return;
    const { data } = state;
    const box = canvas.getBoundingClientRect();
    const x = (event.clientX - box.left) * event.currentTarget.offsetWidth / box.width;
    const y = (event.clientY - box.top) * event.currentTarget.offsetHeight / box.height;
    if (y < MARGIN.top || y > MARGIN.top + state.plotH || x < 0 || x > state.plotW) { hideTip(); return; }
    const nyquist = data.rate / 2;
    const quality = hasCurrentQuality(state.track) ? state.track.quality : null;
    const hertz = hertzAtY(y);
    guide.hidden = false;
    guide.style.top = y + "px";
    guide.style.width = state.plotW + "px";

    const column = Math.min(data.columns - 1, Math.floor((x / state.plotW) * data.columns));
    const row = Math.min(data.bins - 1, Math.max(0, Math.round((hertz / nyquist) * (data.bins - 1))));
    const decibel = (data.bytes[row * data.columns + column] / 255) * 120 - 120;
    const seconds = (x / state.plotW) * data.duration;
    const head = formatClock(seconds) + " · " + (hertz / 1000).toFixed(2) + " кГц · " + decibel.toFixed(0) + " дБ";
    $("spec-readout").textContent = say(head);
    const nodes = [line("spec-tip-title", head)];

    // a dotted quality line under the cursor explains itself
    const lineHit = $("spec-ladder").checked
      ? QUALITY_MARKS.find((mark) => mark.hz < nyquist && Math.abs(MARGIN.top + state.plotH - (mark.hz / nyquist) * state.plotH - y) <= 4)
      : null;
    if (lineHit) {
      nodes.push(line("spec-tip-zone", lineHit.label), line("spec-tip-text", lineHit.text),
        line("spec-tip-note", "Если звук в файле обрывается примерно на этой линии (около " + formatKhz(lineHit.hz) + " кГц), он, скорее всего, сделан из такого MP3. Точно по одной линии определить нельзя: у разных кодировщиков обрыв немного отличается."));
      showTip(event, nodes);
      return;
    }
    const info = explainPoint(hertz, {
      decibel, nyquist, present: data.loud[row] >= presentLevel,
      lossless: quality ? ["lossless", "lossless_fake", "lossless_restored"].includes(quality.verdict) : false,
      cutoff: quality?.cutoff ?? null, verdict: quality?.verdict ?? null, estimate: quality?.estimated_kbps ?? null
    });
    nodes.push(line("spec-tip-zone", info.zone.name), line("spec-tip-text", info.zone.text), line("spec-tip-level", levelWord(decibel)));
    for (const note of info.notes) nodes.push(line("spec-tip-note", note));
    showTip(event, nodes);
  });
  canvas.addEventListener("mouseleave", hideTip);

  yAxis.addEventListener("mousemove", (event) => {
    if (!state.data) return;
    const box = yAxis.getBoundingClientRect();
    const y = (event.clientY - box.top) * yAxis.offsetHeight / box.height;
    if (y < MARGIN.top || y > MARGIN.top + state.plotH) { hideTip(); return; }
    const hertz = hertzAtY(y);
    const info = explainPoint(hertz, { decibel: -120, present: true, nyquist: state.data.rate / 2 });
    guide.hidden = true;
    showTip(event, [line("spec-tip-title", formatKhz(hertz) + " кГц"), line("spec-tip-zone", info.zone.name), line("spec-tip-text", info.zone.text)]);
  });
  yAxis.addEventListener("mouseleave", hideTip);

  legend.addEventListener("mousemove", (event) => {
    if (!state.data) return;
    const box = legend.getBoundingClientRect();
    const y = (event.clientY - box.top) * event.currentTarget.offsetHeight / box.height;
    const x = (event.clientX - box.left) * event.currentTarget.offsetWidth / box.width;
    if (y < MARGIN.top || y > MARGIN.top + state.plotH || x < 10 || x > 34) { hideTip(); return; }
    const decibel = -(((y - MARGIN.top) / state.plotH) * 120);
    guide.hidden = true;
    showTip(event, [line("spec-tip-title", "Шкала громкости"), line("spec-tip-level", Math.round(decibel) + " дБ"), line("spec-tip-zone", levelWord(decibel)),
      line("spec-tip-text", "Чем светлее цвет, тем громче звук на этой частоте. 0 дБ — самый громкий возможный звук, −120 дБ — полная тишина.")]);
  });
  legend.addEventListener("mouseleave", hideTip);

  // the picture follows the window: dragging the edge of the window (or the full-screen button) re-fits it
  let paintFrame = 0;
  new ResizeObserver(() => {
    if (!dialog.open || !state.data) return;
    hideTip();
    window.cancelAnimationFrame(paintFrame);
    paintFrame = window.requestAnimationFrame(paint);
  }).observe(frame);
  onLanguageChange(() => {
    if (!dialog.open) return;
    showVerdict();
    paint();
    $("spec-max").textContent = translate(dialog.classList.contains("is-max") ? "Свернуть окно" : "На весь экран");
  });
  return { open };
}
