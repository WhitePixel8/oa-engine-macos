import { translate } from "./i18n.js";

const $ = id => document.getElementById(id);
const clock = seconds => Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
const db = n => (n > 0 ? "+" : "") + n.toFixed(1);
const hz = n => n < 1000 ? String(n) : +(n / 1000).toFixed(1) + "k";
const tips = [
  "Для стриминга и спокойного прослушивания. Больше места для пиков.",
  "Для динамичных сетов. Сохраняет запас для ударных.",
  "Для клубного сета. Баланс громкости и динамики.",
  "Для плотного звучания. Лимитер может сильнее сгладить атаки."
];

export function initPresets() {
  const select = $("master-target"), trigger = $("master-preset"), list = $("master-presets"), tip = $("master-tip");
  const root = trigger.parentElement;
  let timer;
  const hide = () => { clearTimeout(timer); tip.hidden = true; };
  function hint(index, button) {
    hide();
    timer = setTimeout(() => {
      tip.textContent = translate(tips[index]);
      tip.style.top = (button.getBoundingClientRect().top - root.getBoundingClientRect().top) + "px";
      tip.hidden = false;
    }, 410);
  }
  function close() {
    hide();
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }
  function sync() {
    trigger.disabled = select.disabled;
    trigger.textContent = select.selectedOptions[0]?.textContent || "";
    if (trigger.disabled) close();
  }
  [...select.options].forEach((option, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-describedby", "master-tip");
    button.textContent = option.textContent;
    button.addEventListener("click", () => {
      select.value = option.value;
      select.dispatchEvent(new Event("change"));
      close();
      sync();
      trigger.focus();
    });
    for (const event of ["mouseenter", "focus"]) button.addEventListener(event, () => hint(index, button));
    for (const event of ["mouseleave", "blur"]) button.addEventListener(event, hide);
    list.append(button);
  });
  trigger.addEventListener("mouseenter", () => { if (list.hidden) hint(select.selectedIndex, trigger); });
  trigger.addEventListener("mouseleave", hide);
  trigger.addEventListener("click", () => {
    if (!list.hidden) return close();
    hide();
    list.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    [...list.children].forEach((button, index) => {
      button.textContent = select.options[index].textContent;
      button.classList.toggle("current", index === select.selectedIndex);
    });
  });
  root.addEventListener("keydown", e => {
    if (e.key === "Escape") { close(); trigger.focus(); e.stopPropagation(); }
    if (["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      if (list.hidden) trigger.click();
      const index = [...list.children].indexOf(e.target);
      list.children[index < 0 ? select.selectedIndex : (index + (e.key === "ArrowDown" ? 1 : -1) + tips.length) % tips.length].focus();
    }
  });
  document.addEventListener("pointerdown", e => { if (!root.contains(e.target)) close(); });
  root.addEventListener("focusout", e => { if (!root.contains(e.relatedTarget)) close(); });
  select.addEventListener("change", sync);
  new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ["disabled"], childList: true, subtree: true, characterData: true });
  sync();
}

async function decode(context, file) {
  try {
    return await context.decodeAudioData(await file.arrayBuffer());
  } catch {
    // AIFF and other codecs unsupported by WebView2.
    const response = await fetch("/api/audio/decode?sample_rate=44100&channels=2", { method: "POST", body: file });
    if (!response.ok) throw new Error((await response.json()).error);
    return context.decodeAudioData(await response.arrayBuffer());
  }
}

export function initComparison(toast) {
  const waves = [$("master-wave-before"), $("master-wave-after")];
  const levels = [$("ab-level-a"), $("ab-level-b")], fader = $("ab-fader");
  const buttons = { a: $("ab-a"), b: $("ab-b"), both: $("ab-both") };
  const eq = $("ab-eq");
  let context, selected, version, pending, buffers = [], sources = [], gains = [], meters = [];
  let blendPosition = 50;
  let offset = 0, started = 0, mode = "", frame = 0, loading = false, hover = -1;
  const duration = () => buffers[0]?.duration || selected?.report?.wave?.seconds || 0;
  const now = () => sources.length ? Math.min(duration(), offset + Math.max(0, context.currentTime - started)) : offset;
  const hasB = () => !!selected?.after;
  const colors = ["#52dcf4", "#c49aff"];

  function controls() {
    for (const [key, button] of Object.entries(buttons)) {
      const active = mode === key && sources.length;
      button.disabled = loading || !selected?.before || (key !== "a" && !hasB());
      button.textContent = (loading && mode === key ? "… " : active ? "Ⅱ " : "▶ ") + (key === "both" ? "A+B" : key.toUpperCase());
      button.setAttribute("aria-pressed", String(!!active));
    }
    $("ab-stop").disabled = !selected;
    fader.disabled = !hasB();
    levels[1].disabled = !hasB();
  }

  function mix() {
    // The decks are correlated copies. Linear gains sum to unity, avoiding a +3 dB bump in the centre.
    const blend = mode === "a" ? 0 : mode === "b" ? 1 : +fader.value / 100;
    levels.forEach((level, i) => {
      level.nextElementSibling.textContent = level.value + "%";
      const gain = gains[i]?.gain;
      if (gain) gain.setTargetAtTime(+level.value / 100 * (i ? blend : 1 - blend), context.currentTime, 0.012);
    });
  }

  function spectrum() {
    const width = eq.clientWidth, height = eq.clientHeight;
    if (!width || !height) return;
    const ratio = devicePixelRatio || 1;
    if (eq.width !== Math.round(width * ratio) || eq.height !== Math.round(height * ratio)) {
      eq.width = Math.round(width * ratio);
      eq.height = Math.round(height * ratio);
    }
    const ctx = eq.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const data = selected?.report?.eq;
    const centers = data?.hz || [31,44,63,88,125,177,250,354,500,707,1000,1414,2000,2828,4000,5657,8000,11314,16000];
    const bottom = height - 17, mid = (bottom + 5) / 2, step = (width - 76) / centers.length;
    const x = i => 38 + step * (i + 0.5);
    ctx.font = "10px Consolas, monospace";
    ctx.textAlign = "center";
    for (const n of [-6, 0, 6]) {
      const y = mid - (mid - 6) * n / 6;
      ctx.fillStyle = "#a2acc7";
      ctx.fillText(n > 0 ? "+6" : n, 17, y + 3);
      ctx.fillText(n * 6 - 36, width - 18, y + 3);
      ctx.fillStyle = n ? "#ffffff14" : "#ffffff44";
      ctx.fillRect(38, y, width - 76, 1);
    }
    centers.forEach((frequency, i) => {
      const value = data?.delta[i];
      if (hover === i) {
        ctx.fillStyle = "#ffffff12";
        ctx.fillRect(x(i) - step / 2, 0, step, bottom);
      }
      ctx.fillStyle = "#abb3cd";
      if (step >= 33 || i % 2 === 0) ctx.fillText(hz(frequency), x(i), height - 3);
      if (value == null) return;
      const h = Math.min(mid - 6, Math.max(1, Math.abs(value) / 6 * (mid - 6)));
      ctx.fillStyle = Math.abs(value) < 0.05 ? "#667289" : value < 0 ? "#ff9867" : "#56d8b3";
      ctx.fillRect(x(i) - step * 0.32, mid, step * 0.64, value > 0 ? -h : h);
    });
    meters.forEach(({ analyser, bins }, i) => {
      analyser.getFloatFrequencyData(bins);
      ctx.strokeStyle = colors[i];
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let j = 0; j < centers.length * 4; j++) {
        const frequency = centers[0] * 2 ** ((j / 4 - 0.5) / 2);
        const bin = Math.round(frequency * analyser.fftSize / context.sampleRate);
        const span = Math.max(1, Math.round(bin * 0.045));
        let peak = -72;
        for (let k = Math.max(1, bin - span); k <= Math.min(bins.length - 1, bin + span); k++) peak = Math.max(peak, bins[k]);
        ctx.lineTo(x(j / 4 - 0.5), bottom - 1 - Math.min(1, (peak + 72) / 72) * (bottom - 7));
      }
      ctx.stroke();
    });
    const readout = data && hover >= 0 && hover < centers.length
      ? centers[hover] + " Hz · " + (data.delta[hover] == null ? "—" : db(data.delta[hover]) + " dB") : "";
    if ($("ab-readout").textContent !== readout) $("ab-readout").textContent = readout;
  }

  function draw() {
    const time = now(), total = duration();
    const label = clock(time) + " / " + clock(total);
    if ($("ab-time").textContent !== label) $("ab-time").textContent = label;
    waves.forEach((wave, i) => {
      wave.parentElement.style.setProperty("--played", (total && (!i || hasB()) ? time / total * 100 : 0) + "%");
    });
    spectrum();
  }

  function tick() {
    draw();
    if (sources.length) frame = requestAnimationFrame(tick);
  }

  function stop(position = 0) {
    pending = null;
    loading = false;
    cancelAnimationFrame(frame);
    for (const node of sources) { node.onended = null; node.stop(); node.disconnect(); }
    for (const node of gains) node.disconnect();
    for (const { analyser } of meters) analyser.disconnect();
    sources = []; meters = []; gains = [];
    offset = position;
    controls();
    draw();
  }

  function start() {
    if (offset >= duration()) offset = 0;
    for (const buffer of buffers) {
      const source = context.createBufferSource(), gain = context.createGain(), analyser = context.createAnalyser();
      source.buffer = buffer;
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0.68;
      gain.gain.value = 0;
      source.connect(analyser).connect(gain).connect(context.destination);
      sources.push(source);
      gains.push(gain);
      meters.push({ analyser, bins: new Float32Array(analyser.frequencyBinCount) });
    }
    mix();
    started = context.currentTime + 0.025;
    const lead = sources[0];
    lead.onended = () => { if (sources[0] === lead) stop(); };
    for (const source of sources) source.start(started, offset);
    controls();
    tick();
  }

  async function play(next) {
    if (sources.length && mode === next) return stop(now());
    mode = next;
    if (next === "both" && (blendPosition === 0 || blendPosition === 100)) blendPosition = 50;
    fader.value = String(next === "a" ? 0 : next === "b" ? 100 : blendPosition);
    if (sources.length) { mix(); controls(); return; }
    const token = pending = {};
    loading = true;
    controls();
    try {
      context ??= new AudioContext();
      await context.resume();
      if (pending !== token) return;
      if (!buffers.length) {
        const loaded = await Promise.all([selected.before, selected.after].filter(Boolean).map(async load => decode(context, await load())));
        if (pending !== token) return;
        buffers = loaded;
      }
      loading = false;
      start();
    } catch (error) {
      if (pending === token) { stop(); toast(error.message, "error"); }
    }
  }

  for (const [key, button] of Object.entries(buttons)) button.addEventListener("click", () => void play(key));
  $("ab-stop").addEventListener("click", () => stop());
  for (const level of levels) level.addEventListener("input", mix);
  fader.addEventListener("input", () => { blendPosition = +fader.value; mode = "both"; mix(); controls(); });
  fader.addEventListener("dblclick", () => { fader.value = "50"; fader.dispatchEvent(new Event("input")); });
  waves.forEach((wave, i) => {
    wave.addEventListener("mousemove", e => {
      const view = version?.wave;
      if (!view?.before || (i && !view.after)) { wave.title = ""; return; }
      const fraction = e.offsetX / wave.clientWidth;
      const index = Math.min(view.before.peak.length - 1, Math.floor(fraction * view.before.peak.length));
      const peak = side => 20 * Math.log10(Math.max(1e-6, view[side].peak[index]));
      wave.title = clock(fraction * view.seconds) + " · A " + db(peak("before")) + " dBFS"
        + (view.after ? " · B " + db(peak("after")) + " dBFS · Δ " + db(peak("after") - peak("before")) + " dB" : "");
    });
    wave.addEventListener("click", e => {
      if (!duration() || (i && !hasB())) return;
      const resume = sources.length > 0;
      stop(e.offsetX / wave.clientWidth * duration());
      if (resume) start();
    });
  });
  eq.addEventListener("mousemove", e => {
    hover = Math.floor((e.offsetX - 38) / (eq.clientWidth - 76) * (version?.eq?.hz.length ?? 19));
    if (!sources.length) spectrum();
  });
  eq.addEventListener("mouseleave", () => { hover = -1; spectrum(); });
  new ResizeObserver(spectrum).observe(eq);
  function select(item) {
    if (selected === item && version === item?.report) return;
    selected = item;
    version = item?.report;
    buffers = [];
    mode = "";
    fader.value = String(blendPosition);
    stop();
    $("ab-gain").textContent = version?.eq ? "Δ LUFS " + db(version.eq.gain) + " · " + (version.true_peak ?? "—") + " dBTP" : "";
  }
  $("master-dialog").addEventListener("close", () => select(null));
  return { select, stop };
}
