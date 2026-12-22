// Pure helpers of the spectrogram window (palette, axis marks, formatting); no DOM, so they are tested on their own.
// Spek-like palette: black -> violet -> red -> orange -> yellow -> white
export const STOPS = [[0, [0, 0, 0]], [0.18, [22, 0, 68]], [0.36, [98, 8, 142]], [0.54, [198, 38, 62]], [0.72, [250, 128, 18]], [0.88, [255, 228, 68]], [1, [255, 255, 255]]];

export function buildPalette() {
  const palette = new Uint8ClampedArray(256 * 3);
  for (let level = 0; level < 256; level += 1) {
    const position = level / 255;
    let upper = STOPS.findIndex(([stop]) => stop >= position);
    if (upper <= 0) upper = 1;
    const [from, low] = STOPS[upper - 1];
    const [to, high] = STOPS[upper];
    const mix = (position - from) / (to - from || 1);
    for (let channel = 0; channel < 3; channel += 1) palette[level * 3 + channel] = Math.round(low[channel] + (high[channel] - low[channel]) * mix);
  }
  return palette;
}

export function decodeBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Axis marks: at most `limit` of them, on round numbers. */
export function niceTicks(maximum, steps, limit = 12) {
  const step = steps.find((candidate) => maximum / candidate <= limit) ?? steps[steps.length - 1];
  const ticks = [];
  for (let value = 0; value <= maximum + 1e-9; value += step) ticks.push(value);
  return ticks;
}

export const FREQUENCY_STEPS = [500, 1000, 2000, 2500, 5000, 10000];
export const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

export function formatClock(seconds) {
  const whole = Math.max(0, Math.round(seconds));
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

export function formatKilohertz(hertz) {
  return (hertz / 1000).toFixed(hertz % 1000 ? 1 : 0).replace(/\.0$/, "");
}

export const ZOOM_STEPS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16];
export const BASE_COLUMNS = 1400;
const MAX_COLUMNS = 6000;
const MAX_CELLS = 14e6; // bins x columns the server is asked for

/** How many time columns to ask for at this time zoom (more zoom, finer time resolution). */
export function columnsFor(zoom, bins) {
  const wanted = Math.min(MAX_COLUMNS, Math.max(BASE_COLUMNS, Math.round((BASE_COLUMNS * zoom) / 700) * 700));
  return Math.max(100, Math.min(wanted, Math.floor(MAX_CELLS / Math.max(1, bins))));
}

