// The player's waveform in detail, like a DAW or Rekordbox: the track is decoded once into peaks of three bands (low / mid / high)
// at 300 columns a second, so single kicks and snares are visible. The mouse wheel zooms; zoomed in, the playhead stays centred
// and the waveform moves under it. The waveforms in the track list stay the light 1024-column overview.
import { waveStyle } from "./waveform-render.js";

const RATE = 300;            // columns a second: 3.3 ms each, finer than any drum hit
const DECODE_RATE = 22050;   // decoded at this rate: plenty for drawing, a quarter of the work of 44.1 kHz
const MIN_SPAN = 2;          // seconds visible when zoomed in all the way
const KEEP = 6;              // tracks kept decoded (about 1 MB each for 5 minutes)
const cache = new Map();     // track id -> detail, or the promise of one
let view = { trackId: null, start: 0, span: 0 };

export function dockDetail(trackId) {
  const detail = cache.get(trackId);
  return detail && !(detail instanceof Promise) ? detail : null;
}

// One-pole low-pass, run twice for a steeper slope: cheap enough for a whole track in a few hundred milliseconds
function lowPass(input, cutoff) {
  const output = new Float32Array(input.length);
  const a = Math.exp(-2 * Math.PI * cutoff / DECODE_RATE);
  let first = 0;
  let second = 0;
  for (let index = 0; index < input.length; index += 1) {
    first = (1 - a) * input[index] + a * first;
    second = (1 - a) * first + a * second;
    output[index] = second;
  }
  return output;
}

export function buildDockDetail(trackId, url) {
  if (!trackId || !url) return Promise.resolve(null);
  if (cache.has(trackId)) return Promise.resolve(cache.get(trackId));
  const job = (async () => {
    const bytes = await (await fetch(url)).arrayBuffer();
    const audio = await new OfflineAudioContext(1, 1, DECODE_RATE).decodeAudioData(bytes);
    const mono = new Float32Array(audio.length);
    for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
      const data = audio.getChannelData(channel);
      for (let index = 0; index < data.length; index += 1) mono[index] += data[index] / audio.numberOfChannels;
    }
    const low = lowPass(mono, 200);
    const belowHigh = lowPass(mono, 2200);
    const step = DECODE_RATE / RATE;
    const columns = Math.ceil(mono.length / step);
    const detail = { duration: mono.length / DECODE_RATE, peak: new Float32Array(columns), low: new Float32Array(columns), mid: new Float32Array(columns), high: new Float32Array(columns) };
    for (let column = 0; column < columns; column += 1) {
      let peak = 0, lowPeak = 0, midPeak = 0, highPeak = 0;
      for (let index = Math.floor(column * step), end = Math.min(mono.length, Math.floor((column + 1) * step)); index < end; index += 1) {
        const value = Math.abs(mono[index]);
        if (value > peak) peak = value;
        const lowValue = Math.abs(low[index]);
        if (lowValue > lowPeak) lowPeak = lowValue;
        const midValue = Math.abs(belowHigh[index] - low[index]);
        if (midValue > midPeak) midPeak = midValue;
        const highValue = Math.abs(mono[index] - belowHigh[index]);
        if (highValue > highPeak) highPeak = highValue;
      }
      detail.peak[column] = peak;
      detail.low[column] = lowPeak;
      detail.mid[column] = midPeak;
      detail.high[column] = highPeak;
    }
    const sorted = Float32Array.from(detail.peak).sort();
    detail.reference = Math.max(1e-3, sorted[Math.floor(sorted.length * 0.995)] || 1); // a single clipped peak does not shrink the rest
    return detail;
  })();
  cache.set(trackId, job);
  return job.then((detail) => {
    cache.set(trackId, detail);
    while (cache.size > KEEP) cache.delete(cache.keys().next().value);
    return detail;
  }, (error) => {
    cache.delete(trackId);
    throw error;
  });
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// How much of the track is visible: the whole track until the user zooms with the wheel
export function dockSpan(trackId, duration) {
  if (view.trackId !== trackId || !(view.span > 0)) view = { trackId, span: duration };
  view.span = clamp(view.span, Math.min(MIN_SPAN, duration), duration);
  return view.span;
}

export function zoomDock(trackId, duration, factor) {
  view = { trackId, span: clamp(dockSpan(trackId, duration) * factor, Math.min(MIN_SPAN, duration), duration) };
  return view.span;
}

// The visible part. Zoomed in, the playhead stays in the middle and the waveform moves under it (as on a DJ player):
// at the very start and end of the track the empty half is shown rather than the playhead leaving the centre.
export function dockShown(trackId, duration, playhead) {
  const span = dockSpan(trackId, duration);
  return span >= duration ? { start: 0, span: duration, zoomed: false } : { start: playhead - span / 2, span, zoomed: true };
}

export function drawDockDetail(context, width, height, detail, shown, kind = waveStyle()) {
  const density = Math.max(1, context.getTransform?.().a || 1);
  const columns = Math.max(2, Math.round(width * density));
  const columnWidth = width / columns;
  const center = height / 2;
  const half = height * 0.47;
  const rate = detail.rate || RATE;
  for (let column = 0; column < columns; column += 1) {
    const from = Math.floor((shown.start + column / columns * shown.span) * rate);
    const to = Math.max(from + 1, Math.floor((shown.start + (column + 1) / columns * shown.span) * rate));
    let peak = 0, low = 0, mid = 0, high = 0;
    if (to <= 0 || from >= detail.peak.length) continue;  // before the start or after the end (a centred view at the track's edges)
    // height: the loudest moment in the pixel; colour: the bands summed over the pixel, so a zoomed-out pixel shows the average of the
    // colours it covers (taking each band's maximum separately would mix every pixel towards yellow-white and change colour on zoom)
    for (let index = Math.max(0, from); index < Math.min(detail.peak.length, to); index += 1) {
      if (detail.peak[index] > peak) peak = detail.peak[index];
      low += detail.low[index];
      mid += detail.mid[index];
      high += detail.high[index];
    }
    const amplitude = Math.min(1, peak / detail.reference) * half;
    if (amplitude < 0.3) continue;
    const x = column * columnWidth;
    const bandTotal = Math.max(1e-6, low + mid + high);
    if (kind === "loading") {  // the shape only, in grey, while the full waveform (and its real colours) is being decoded
      context.fillStyle = "rgba(150, 158, 190, .45)";
      context.fillRect(x, center - amplitude, columnWidth + 0.35, amplitude * 2);
    } else if (kind === "rgb") {
      const loudest = Math.max(1e-6, low, mid, high);
      const channel = (value) => Math.round(55 + 200 * Math.pow(value / loudest, 0.85));
      context.fillStyle = "rgb(" + channel(low) + "," + channel(mid) + "," + channel(high) + ")";
      context.fillRect(x, center - amplitude, columnWidth + 0.35, amplitude * 2);
    } else {
      const [outer, middle, inner] = kind === "blue" ? ["#1f56d6", "#5b94ff", "#cfe4ff"] : ["#2f6bff", "#ffab24", "#fff3df"];
      const middleHeight = kind === "blue" ? amplitude * 0.7 : amplitude * Math.min(1, (mid + high) / bandTotal * 1.3);
      const innerHeight = kind === "blue" ? amplitude * 0.38 : Math.min(middleHeight, amplitude * Math.min(1, high / bandTotal * 1.9));
      context.fillStyle = outer;
      context.fillRect(x, center - amplitude, columnWidth + 0.35, amplitude * 2);
      context.fillStyle = middle;
      context.fillRect(x, center - middleHeight, columnWidth + 0.35, middleHeight * 2);
      context.fillStyle = inner;
      context.fillRect(x, center - innerHeight, columnWidth + 0.35, innerHeight * 2);
    }
  }
}

// The light overview of the track list (1024 columns of low / mid / high) in the same form, so the player can show the track's shape
// (in grey) while the full waveform is being decoded. Its bands are measured differently, so its colours would not match.
const overviewCache = new WeakMap();
export function detailFromBands(bands, duration) {
  let detail = overviewCache.get(bands);
  if (!detail || detail.duration !== duration) {
    const count = bands.length;
    detail = { duration, rate: count / duration, peak: new Float32Array(count), low: new Float32Array(count), mid: new Float32Array(count), high: new Float32Array(count) };
    bands.forEach((band, index) => {
      detail.low[index] = Number(band?.low) || 0;
      detail.mid[index] = Number(band?.mid) || 0;
      detail.high[index] = Number(band?.high) || 0;
      detail.peak[index] = detail.low[index] + detail.mid[index] + detail.high[index];
    });
    const sorted = Float32Array.from(detail.peak).sort();
    detail.reference = Math.max(1e-3, sorted[Math.floor(count * 0.995)] || 1);
    overviewCache.set(bands, detail);
  }
  return detail;
}
