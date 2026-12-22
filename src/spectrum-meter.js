// Mini spectrum analyser under the volume slider of the player dock. It only shows the sound (nothing is changed): a smooth
// filled spectrum on a logarithmic frequency scale with a dB grid, an optional peak-hold line, and the display modes a mixing
// engineer expects (speed, resolution, range, tilt, channels, freeze). The track's audio is routed once through Web Audio:
// player -> speakers, and in parallel player -> analysers. The element's own volume still applies; the drawing undoes it, so
// the analyser shows the track itself, not the position of the volume slider.
const STORE_KEY = "oa-spectrum-meter";
const DEFAULTS = { view: "fill", speed: "medium", resolution: "medium", range: 90, tilt: 4.5, peaks: true, channels: "sum" };
const OPTIONS = [
  { key: "view", label: "Вид", choices: [["fill", "Заливка"], ["line", "Линия"], ["bars", "Полосы"]] },
  { key: "speed", label: "Скорость", choices: [["very-slow", "Очень медленно"], ["slow", "Медленно"], ["medium", "Средне"], ["fast", "Быстро"], ["very-fast", "Очень быстро"]] },
  { key: "resolution", label: "Разрешение", choices: [["low", "Низкое"], ["medium", "Среднее"], ["high", "Высокое"], ["max", "Максимум"]] },
  { key: "range", label: "Диапазон", choices: [[60, "60 дБ"], [90, "90 дБ"], [120, "120 дБ"]] },
  { key: "tilt", label: "Наклон", choices: [[0, "0"], [3, "3 дБ/окт"], [4.5, "4,5 дБ/окт"]] },
  { key: "channels", label: "Каналы", choices: [["sum", "Сумма Л+П"], ["lr", "Л / П"], ["ms", "Середина / Бока"]] },
  { key: "peaks", label: "Пики", choices: [[true, "Вкл"], [false, "Выкл"]] }
];
const FALL_DB_PER_SECOND = { "very-slow": 10, slow: 22, medium: 45, fast: 90, "very-fast": 200 };
const OCTAVE_WIDTH = { low: 1 / 3, medium: 1 / 6, high: 1 / 12, max: 1 / 24 };
const F_MIN = 20;
const F_MAX = 20000;
const TOP_DB = -12; // the top of the scale: a loud master with 4.5 dB/oct tilt sits just under it
const PEAK_FALL_DB_PER_SECOND = 6;
const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const COLORS = {
  sum: [{ fill: "165, 139, 255", line: "#c9b8ff" }],
  lr: [{ fill: "103, 216, 244", line: "#8fe6fb" }, { fill: "255, 130, 190", line: "#ff9fcd" }],
  ms: [{ fill: "165, 139, 255", line: "#c9b8ff" }, { fill: "255, 184, 107", line: "#ffc98d" }]
};
const LEGEND = { sum: [], lr: ["L", "R"], ms: ["M", "S"] };

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_KEY) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(settings));
  } catch { /* private window: the choice lasts this session */ }
}

const frequencyAt = (share) => F_MIN * Math.pow(F_MAX / F_MIN, share);
const shareOf = (frequency) => Math.log(frequency / F_MIN) / Math.log(F_MAX / F_MIN);

function noteName(frequency) {
  const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
  return NOTES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}

function formatFrequency(frequency) {
  return frequency >= 1000 ? (frequency / 1000).toFixed(frequency >= 10000 ? 1 : 2) + " kHz" : Math.round(frequency) + " Hz";
}

// third-octave band centres for the bar view (ISO 266)
const BAR_CENTRES = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150,
  4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];

export function initSpectrumMeter(player, getVolume) {
  const host = document.getElementById("dock-spectrum");
  const canvas = document.getElementById("dock-spectrum-canvas");
  const menuButton = document.getElementById("dock-spectrum-menu");
  const panel = document.getElementById("dock-spectrum-panel");
  if (!host || !canvas || !player) return;
  const context2d = canvas.getContext("2d");
  let settings = loadSettings();
  let graph = null; // { audio, analysers: { sum, l, r, m, s }, bins }
  let frozen = false;
  let hover = null; // { x, y } in CSS pixels
  let frame = 0;
  let lastTime = 0;
  let curves = []; // per drawn channel: Float32Array of dB per display point
  let peaks = [];
  let bands = null; // per display point: [firstBin, lastBin, weightForInterpolation]
  let bandsKey = "";
  let width = 0;
  let height = 0;
  let scale = 1;

  // ---- audio ------------------------------------------------------------------------------------------------------------------
  let starting = null;

  // The player is moved onto Web Audio only once the audio context really runs: until then (a browser still waiting for a
  // click) the track keeps playing straight to the speakers, never into a sleeping context that would silence it.
  function connectWhenRunning() {
    if (graph || starting) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    let audio;
    try {
      audio = new AudioContextClass({ latencyHint: "interactive" });
    } catch {
      return;
    }
    starting = audio.resume().then(() => {
      if (audio.state === "running") buildGraph(audio);
      else void audio.close().catch(() => {});
    }).catch(() => {}).finally(() => { starting = null; start(); });
  }

  function buildGraph(audio) {
    try {
      const source = player.attachAudio(audio);
      source.connect(audio.destination); // what is heard, exactly as before
      const make = () => {
        const node = audio.createAnalyser();
        node.fftSize = 8192; // ~5.4 Hz per bin at 44.1 kHz: the low end is resolved
        node.smoothingTimeConstant = 0;
        node.minDecibels = -140;
        node.maxDecibels = 0;
        return node;
      };
      const analysers = { sum: make(), l: make(), r: make(), m: make(), s: make() };
      source.connect(analysers.sum);
      const splitter = audio.createChannelSplitter(2);
      source.connect(splitter);
      splitter.connect(analysers.l, 0);
      splitter.connect(analysers.r, 1);
      // mid = (L + R) / 2, side = (L - R) / 2: two gains per channel summed into the analyser input
      const gain = (value) => { const node = audio.createGain(); node.gain.value = value; return node; };
      const [lm, rm, ls, rs] = [gain(0.5), gain(0.5), gain(0.5), gain(-0.5)];
      splitter.connect(lm, 0); splitter.connect(rm, 1); splitter.connect(ls, 0); splitter.connect(rs, 1);
      lm.connect(analysers.m); rm.connect(analysers.m); ls.connect(analysers.s); rs.connect(analysers.s);
      graph = { audio, analysers, data: new Float32Array(analysers.sum.frequencyBinCount) };
      // the system can suspend audio (another app takes the device): the track must not fall silent with it
      audio.addEventListener("statechange", () => {
        if (audio.state === "suspended" && !player.paused) void audio.resume().catch(() => {});
      });
    } catch (error) {
      console.warn("Spectrum analyser unavailable:", error);
    }
  }

  player.unlock = () => {
    if (graph && graph.audio.state !== "running") void graph.audio.resume().catch(() => {});
    else connectWhenRunning();
  };
  player.addEventListener("play", () => {
    player.unlock();
    start();
  });

  // ---- geometry -----------------------------------------------------------------------------------------------------------------
  function resize() {
    const box = canvas.getBoundingClientRect();
    scale = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, Math.round(box.width * scale));
    height = Math.max(1, Math.round(box.height * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      curves = [];
      peaks = [];
    }
    draw();
  }

  function pointCount() {
    return Math.max(16, Math.round(width / (2 * scale)) + 1);
  }

  // which FFT bins feed each display point: a fractional-octave band around its frequency (the resolution setting)
  function bandMap(sampleRate, binCount) {
    const key = [pointCount(), sampleRate, binCount, settings.resolution].join("|");
    if (key === bandsKey && bands) return bands;
    const half = OCTAVE_WIDTH[settings.resolution] / 2;
    const binHz = sampleRate / 2 / binCount;
    bands = Array.from({ length: pointCount() }, (_, index) => {
      const frequency = frequencyAt(index / (pointCount() - 1));
      const low = Math.max(1, Math.floor((frequency * Math.pow(2, -half)) / binHz));
      const high = Math.min(binCount - 1, Math.ceil((frequency * Math.pow(2, half)) / binHz));
      return [low, Math.max(low, high), frequency / binHz];
    });
    bandsKey = key;
    return bands;
  }

  function levelsFrom(analyser, map, volumeCorrection) {
    analyser.getFloatFrequencyData(graph.data);
    const data = graph.data;
    const out = new Float32Array(map.length);
    map.forEach(([low, high, exact], index) => {
      let level;
      if (high - low <= 1) { // narrower than a bin: interpolate between the two nearest bins
        const left = Math.min(data.length - 2, Math.max(0, Math.floor(exact)));
        const share = exact - left;
        level = data[left] * (1 - share) + data[left + 1] * share;
      } else { // average the power of the band, back to dB
        let power = 0;
        for (let bin = low; bin <= high; bin += 1) power += Math.pow(10, data[bin] / 10);
        level = 10 * Math.log10(power / (high - low + 1) + 1e-20);
      }
      const frequency = frequencyAt(index / (map.length - 1));
      out[index] = level + volumeCorrection + settings.tilt * Math.log2(frequency / 1000);
    });
    return out;
  }

  function channelAnalysers() {
    if (!graph) return [];
    if (settings.channels === "lr") return [graph.analysers.l, graph.analysers.r];
    if (settings.channels === "ms") return [graph.analysers.m, graph.analysers.s];
    return [graph.analysers.sum];
  }

  // ---- animation ----------------------------------------------------------------------------------------------------------------
  function start() {
    if (!frame) {
      lastTime = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    frame = 0;
    const seconds = Math.min(0.1, (now - lastTime) / 1000);
    lastTime = now;
    const playing = !player.paused && !player.ended;
    let alive = false;
    if (!frozen && graph) {
      const map = bandMap(graph.audio.sampleRate, graph.analysers.sum.frequencyBinCount);
      const volume = Number(getVolume?.() ?? 1);
      const correction = volume > 0.01 ? -20 * Math.log10(volume) : 0;
      const floor = TOP_DB - settings.range - 6;
      const fall = FALL_DB_PER_SECOND[settings.speed] * seconds;
      channelAnalysers().forEach((analyser, channel) => {
        const fresh = playing ? levelsFrom(analyser, map, correction) : null;
        const curve = curves[channel]?.length === map.length ? curves[channel] : new Float32Array(map.length).fill(floor);
        const peak = peaks[channel]?.length === map.length ? peaks[channel] : new Float32Array(map.length).fill(floor);
        for (let index = 0; index < map.length; index += 1) {
          const target = fresh ? Math.max(floor, fresh[index]) : floor;
          // instant rise, release at the chosen speed (like a meter's ballistics)
          curve[index] = target > curve[index] ? curve[index] + (target - curve[index]) * 0.7 : Math.max(target, curve[index] - fall);
          peak[index] = Math.max(curve[index], peak[index] - PEAK_FALL_DB_PER_SECOND * seconds);
          if (curve[index] > floor + 0.5 || peak[index] > floor + 0.5) alive = true;
        }
        curves[channel] = curve;
        peaks[channel] = peak;
      });
      curves.length = channelAnalysers().length;
      peaks.length = curves.length;
    }
    draw();
    if ((playing || alive) && !frozen && !document.hidden) frame = requestAnimationFrame(tick);
  }

  document.addEventListener("visibilitychange", () => { if (!document.hidden && !player.paused) start(); });

  // ---- drawing ------------------------------------------------------------------------------------------------------------------
  const yOf = (db) => ((TOP_DB - db) / settings.range) * height;

  function drawGrid() {
    context2d.lineWidth = 1;
    context2d.font = `${8 * scale}px "Segoe UI", sans-serif`;
    context2d.textBaseline = "bottom";
    for (const frequency of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(shareOf(frequency) * width) + 0.5;
      const major = frequency === 100 || frequency === 1000 || frequency === 10000;
      context2d.strokeStyle = major ? "rgba(150, 160, 210, 0.16)" : "rgba(150, 160, 210, 0.07)";
      context2d.beginPath(); context2d.moveTo(x, 0); context2d.lineTo(x, height); context2d.stroke();
      if (major) {
        context2d.fillStyle = "rgba(170, 178, 214, 0.45)";
        context2d.fillText(frequency >= 1000 ? frequency / 1000 + "k" : String(frequency), x + 2 * scale, height - 1 * scale);
      }
    }
    const step = settings.range > 90 ? 24 : 12;
    for (let db = TOP_DB - step; db > TOP_DB - settings.range; db -= step) {
      const y = Math.round(yOf(db)) + 0.5;
      context2d.strokeStyle = "rgba(150, 160, 210, 0.07)";
      context2d.beginPath(); context2d.moveTo(0, y); context2d.lineTo(width, y); context2d.stroke();
    }
  }

  function curvePath(curve) {
    context2d.beginPath();
    curve.forEach((db, index) => {
      const x = (index / (curve.length - 1)) * width;
      const y = Math.min(height, Math.max(0, yOf(db)));
      if (index === 0) context2d.moveTo(x, y); else context2d.lineTo(x, y);
    });
  }

  function drawCurve(curve, color, withFill) {
    curvePath(curve);
    if (withFill) {
      context2d.lineTo(width, height);
      context2d.lineTo(0, height);
      context2d.closePath();
      const gradient = context2d.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, `rgba(${color.fill}, 0.55)`);
      gradient.addColorStop(1, `rgba(${color.fill}, 0.04)`);
      context2d.fillStyle = gradient;
      context2d.fill();
      curvePath(curve);
    }
    context2d.strokeStyle = color.line;
    context2d.lineWidth = 1.2 * scale;
    context2d.lineJoin = "round";
    context2d.stroke();
  }

  function drawBars(curve, color, peak, channel, channelCount) {
    const gap = 1 * scale;
    const slot = width / BAR_CENTRES.length;
    const share = (slot - gap) / channelCount; // two channels stand side by side in each band, never on top of each other
    BAR_CENTRES.forEach((centre, index) => {
      const position = Math.round(shareOf(centre) * (curve.length - 1));
      const db = curve[Math.min(curve.length - 1, Math.max(0, position))];
      const x = index * slot + gap / 2 + channel * share;
      const y = Math.min(height, Math.max(0, yOf(db)));
      const gradient = context2d.createLinearGradient(0, y, 0, height);
      gradient.addColorStop(0, `rgba(${color.fill}, 0.95)`);
      gradient.addColorStop(1, `rgba(${color.fill}, 0.25)`);
      context2d.fillStyle = gradient;
      context2d.fillRect(x, y, share, height - y);
      if (peak && settings.peaks) {
        const peakY = Math.min(height, Math.max(0, yOf(peak[Math.min(peak.length - 1, Math.max(0, position))])));
        context2d.fillStyle = color.line;
        context2d.fillRect(x, peakY, share, Math.max(1, scale));
      }
    });
  }

  function drawReadout() {
    if (!hover) return;
    const x = hover.x * scale;
    const frequency = frequencyAt(Math.min(1, Math.max(0, x / width)));
    const index = Math.round((x / width) * ((curves[0]?.length || 1) - 1));
    const level = curves[0]?.[index];
    const text = `${formatFrequency(frequency)} · ${noteName(frequency)}` + (Number.isFinite(level) && level > TOP_DB - settings.range ? ` · ${Math.round(level)} dB` : "");
    context2d.strokeStyle = "rgba(255, 255, 255, 0.35)";
    context2d.lineWidth = 1;
    context2d.beginPath(); context2d.moveTo(Math.round(x) + 0.5, 0); context2d.lineTo(Math.round(x) + 0.5, height); context2d.stroke();
    context2d.font = `${9 * scale}px "Segoe UI", sans-serif`;
    context2d.textBaseline = "top";
    const textWidth = context2d.measureText(text).width;
    const left = Math.min(width - textWidth - 4 * scale, Math.max(2 * scale, x + 4 * scale));
    context2d.fillStyle = "rgba(9, 11, 23, 0.8)";
    context2d.fillRect(left - 2 * scale, 1 * scale, textWidth + 4 * scale, 12 * scale);
    context2d.fillStyle = "#f2f3ff";
    context2d.fillText(text, left, 2 * scale);
  }

  function draw() {
    if (!width || !height) return;
    context2d.clearRect(0, 0, width, height);
    drawGrid();
    const palette = COLORS[settings.channels] || COLORS.sum;
    curves.forEach((curve, channel) => {
      const color = palette[channel] || palette[0];
      if (settings.view === "bars") drawBars(curve, color, peaks[channel], channel, curves.length);
      else drawCurve(curve, color, settings.view === "fill");
      if (settings.peaks && settings.view !== "bars" && peaks[channel]) {
        curvePath(peaks[channel]);
        context2d.strokeStyle = "rgba(255, 255, 255, 0.28)";
        context2d.lineWidth = 1 * scale;
        context2d.stroke();
      }
    });
    context2d.font = `600 ${8 * scale}px "Segoe UI", sans-serif`;
    context2d.textBaseline = "top";
    (LEGEND[settings.channels] || []).forEach((label, channel) => {
      context2d.fillStyle = (palette[channel] || palette[0]).line;
      context2d.fillText(label, 3 * scale + channel * 10 * scale, 2 * scale);
    });
    if (frozen) {
      context2d.fillStyle = "rgba(103, 216, 244, 0.9)";
      context2d.fillText("FREEZE", width - 40 * scale, height - 11 * scale);
    }
    drawReadout();
  }

  // ---- interaction --------------------------------------------------------------------------------------------------------------
  canvas.addEventListener("pointermove", (event) => {
    const box = canvas.getBoundingClientRect();
    hover = { x: event.clientX - box.left, y: event.clientY - box.top };
    if (!frame) draw();
  });
  canvas.addEventListener("pointerleave", () => { hover = null; if (!frame) draw(); });
  canvas.addEventListener("dblclick", () => setFrozen(!frozen));

  function setFrozen(value) {
    frozen = value;
    host.classList.toggle("is-frozen", frozen);
    renderPanel();
    if (frozen) draw(); else start();
  }

  function renderPanel() {
    panel.replaceChildren(...OPTIONS.map((option) => {
      const row = document.createElement("div");
      row.className = "dock-spectrum-row";
      const name = document.createElement("span");
      name.textContent = option.label;
      const group = document.createElement("div");
      group.className = "dock-spectrum-choices";
      for (const [value, label] of option.choices) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.setAttribute("aria-pressed", String(settings[option.key] === value));
        button.addEventListener("click", () => {
          settings = { ...settings, [option.key]: value };
          saveSettings(settings);
          if (option.key === "resolution") bandsKey = "";
          if (option.key === "channels") { curves = []; peaks = []; }
          renderPanel();
          start();
          draw();
        });
        group.append(button);
      }
      row.append(name, group);
      return row;
    }), (() => {
      const row = document.createElement("div");
      row.className = "dock-spectrum-row";
      const freeze = document.createElement("button");
      freeze.type = "button";
      freeze.className = "dock-spectrum-freeze";
      freeze.textContent = frozen ? "Продолжить" : "Заморозить";
      freeze.title = "Двойной клик по спектру тоже замораживает картинку";
      freeze.addEventListener("click", () => setFrozen(!frozen));
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "dock-spectrum-freeze";
      reset.textContent = "Сбросить пики";
      reset.addEventListener("click", () => { peaks = []; draw(); start(); });
      row.append(freeze, reset);
      return row;
    })());
  }

  function closePanel() {
    panel.hidden = true;
    menuButton.setAttribute("aria-expanded", "false");
  }

  menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (panel.hidden) {
      renderPanel();
      panel.hidden = false;
      menuButton.setAttribute("aria-expanded", "true");
    } else closePanel();
  });
  document.addEventListener("pointerdown", (event) => { if (!panel.hidden && !host.contains(event.target)) closePanel(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !panel.hidden) closePanel(); });

  new ResizeObserver(resize).observe(canvas);
  resize();
}
