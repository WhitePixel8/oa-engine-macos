// Track waveform drawing in three DJ-software styles. Input: [{low, mid, high}] per column (0..1, relative to the loudest column).
//   3band: blue (everything) / amber (mids + highs) / cream (highs) layers, like Rekordbox "3-Band"
//   rgb:   one colour per column, low = red, mid = green, high = blue
//   blue:  single-hue blue, brighter towards the core
export const WAVE_STYLES = ["3band", "rgb", "blue"];
const STORAGE_KEY = "oa-waveform-style-v2"; // v2: RGB became the default; a choice made before that is not carried over

let style = "rgb";
try {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (WAVE_STYLES.includes(stored)) style = stored;
} catch { /* storage blocked */ }

export function waveStyle() {
  return style;
}

export function setWaveStyle(next) {
  if (!WAVE_STYLES.includes(next)) return style;
  style = next;
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* private window */ }
  return style;
}

// Brings any number of source columns to exactly `columns` values: peaks are kept when shrinking, values are interpolated when stretching.
export function resampleBands(bands, columns) {
  const result = { low: new Float32Array(columns), mid: new Float32Array(columns), high: new Float32Array(columns) };
  const count = bands.length;
  if (!count || columns < 1) return result;
  for (let column = 0; column < columns; column += 1) {
    const start = column * count / columns;
    const end = (column + 1) * count / columns;
    for (const key of ["low", "mid", "high"]) {
      let value;
      if (end - start <= 1) {
        const position = Math.min(count - 1, Math.max(0, (start + end) / 2 - 0.5));
        const first = Math.floor(position);
        const fraction = position - first;
        const left = Number(bands[first]?.[key]) || 0;
        const right = Number(bands[Math.min(count - 1, first + 1)]?.[key]) || 0;
        value = left + (right - left) * fraction;
      } else {
        value = 0;
        for (let index = Math.floor(start); index < Math.min(count, Math.ceil(end)); index += 1) value = Math.max(value, Number(bands[index]?.[key]) || 0);
      }
      result[key][column] = Math.max(0, value);
    }
  }
  return result;
}

const gainCache = new WeakMap();
const resampleCache = new WeakMap(); // redrawn several times a second while playing

// Quiet tracks (or ones with one huge peak) should still fill the height: scale by a high percentile instead of the single maximum.
function referenceLevel(bands) {
  let cached = gainCache.get(bands);
  if (cached === undefined) {
    const totals = bands.map((band) => (Number(band?.low) || 0) + (Number(band?.mid) || 0) + (Number(band?.high) || 0)).sort((first, second) => first - second);
    cached = Math.max(0.25, totals[Math.floor(totals.length * 0.97)] || 1);
    gainCache.set(bands, cached);
  }
  return cached;
}

const compress = (value) => Math.min(1, Math.pow(Math.max(0, value), 0.7));

function fillLayer(context, tops, scale, center, half, color) {
  const columns = tops.length;
  context.fillStyle = color;
  context.beginPath();
  context.moveTo(0, center - tops[0] * half);
  for (let column = 1; column < columns; column += 1) context.lineTo(column * scale, center - tops[column] * half);
  for (let column = columns - 1; column >= 0; column -= 1) context.lineTo(column * scale, center + tops[column] * half);
  context.closePath();
  context.fill();
}

function paint(context, kind, data, scale, center, half) {
  const columns = data.low.length;
  const outer = new Float32Array(columns);
  const middle = new Float32Array(columns);
  const inner = new Float32Array(columns);
  for (let column = 0; column < columns; column += 1) {
    const total = data.low[column] + data.mid[column] + data.high[column];
    outer[column] = Math.max(0.02, compress(total));
    if (kind === "3band") {
      middle[column] = Math.min(outer[column], compress(data.mid[column] + data.high[column]));
      inner[column] = Math.min(middle[column], compress(data.high[column] * 1.6));
    } else {
      middle[column] = outer[column] * 0.7;
      inner[column] = outer[column] * 0.38;
    }
  }
  if (kind === "3band") {
    fillLayer(context, outer, scale, center, half, "#2f6bff");
    fillLayer(context, middle, scale, center, half, "#ffab24");
    fillLayer(context, inner, scale, center, half, "#fff3df");
  } else if (kind === "blue") {
    fillLayer(context, outer, scale, center, half, "#1f56d6");
    fillLayer(context, middle, scale, center, half, "#5b94ff");
    fillLayer(context, inner, scale, center, half, "#cfe4ff");
  } else {
    for (let column = 0; column < columns; column += 1) {
      const peak = Math.max(1e-6, data.low[column], data.mid[column], data.high[column]);
      const channel = (value) => Math.round(55 + 200 * Math.pow(value / peak, 0.85));
      context.fillStyle = "rgb(" + channel(data.low[column]) + "," + channel(data.mid[column]) + "," + channel(data.high[column]) + ")";
      const amplitude = outer[column] * half;
      context.fillRect(column * scale, center - amplitude, Math.max(scale, 1 / (scale || 1)), amplitude * 2);
    }
  }
}

export function drawBands(context, width, height, bands, ratio = 0, kind = style) {
  if (!bands?.length || width <= 0 || height <= 0) return;
  const density = Math.max(1, context.getTransform?.().a || 1);
  const columns = Math.max(2, Math.min(4096, Math.round(width * density)));
  const scale = width / columns;
  let cached = resampleCache.get(bands);
  if (!cached || cached.columns !== columns) {
    const level = referenceLevel(bands);
    const resampled = resampleBands(bands, columns);
    for (const key of ["low", "mid", "high"]) for (let column = 0; column < columns; column += 1) resampled[key][column] /= level;
    cached = { columns, resampled };
    resampleCache.set(bands, cached);
  }
  const resampled = cached.resampled;
  const center = height / 2;
  const half = height * 0.47;
  const previousAlpha = context.globalAlpha;
  if (ratio > 0) {
    context.globalAlpha = 0.5;
    paint(context, kind, resampled, scale, center, half);
    context.save();
    context.beginPath();
    context.rect(0, 0, Math.min(1, ratio) * width, height);
    context.clip();
    context.globalAlpha = 1;
    paint(context, kind, resampled, scale, center, half);
    context.restore();
  } else {
    context.globalAlpha = 1;
    paint(context, kind, resampled, scale, center, half);
  }
  context.globalAlpha = previousAlpha;
}

// Until real frequency data exists (peaks only), a waveform is drawn from the peaks with a fixed low / mid / high split.
export function bandsFromPeaks(peaks) {
  return (peaks ?? []).map((peak) => {
    const value = Math.max(0, Math.min(1, Number(peak) || 0));
    return { low: value * 0.55, mid: value * 0.3, high: value * 0.15 };
  });
}
