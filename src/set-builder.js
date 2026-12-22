// Set generator. Manual mode is a plain filter; smart mode builds the running order the way DJs do:
// harmonic mixing on the Camelot wheel, small tempo steps, a tempo curve over the whole set,
// and a gradual genre shift. Artists may repeat. Energy is deliberately not used: it is not reliable yet.
import { GENRE_BY_NAME, getGenreFamily } from "./genre-taxonomy.js";

// Tempo curve: position 0..1 in the set -> share (0..1) of the BPM span of the chosen tracks; null = no tempo goal.
export const TEMPO_ARCS = {
  flat: { label: "Ровный темп: без цели, только плавные переходы", at: () => null },
  up: { label: "Темп растёт: от медленных к быстрым", at: (t) => t },
  wave: { label: "Волна: разогрев → пик → небольшой спад", at: (t) => (t < 0.75 ? t / 0.75 : 1 - ((t - 0.75) / 0.25) * 0.25) },
  down: { label: "Темп падает: от быстрых к медленным", at: (t) => 1 - t }
};

const key = (value) => String(value ?? "").trim().toLowerCase();

export function parseCamelot(value) {
  const match = String(value ?? "").match(/^(1[0-2]|[1-9])([AB])$/i);
  return match ? { number: Number(match[1]), letter: match[2].toUpperCase() } : null;
}

const MAJOR = { C: 8, G: 9, D: 10, A: 11, E: 12, B: 1, "F#": 2, GB: 2, DB: 3, "C#": 3, AB: 4, "G#": 4, EB: 5, "D#": 5, BB: 6, "A#": 6, F: 7 };
const MINOR = { A: 8, E: 9, B: 10, "F#": 11, GB: 11, DB: 12, "C#": 12, AB: 1, "G#": 1, EB: 2, "D#": 2, BB: 3, "A#": 3, F: 4, C: 5, G: 6, D: 7 };

// ID3 key tags come as "8A", "Am", "F#m", "A minor"...; returns a Camelot code or null.
export function keyToCamelot(value) {
  const text = String(value ?? "").trim();
  if (parseCamelot(text)) return text.toUpperCase();
  const match = text.replace(/\s+/g, "").match(/^([A-Ga-g][#b♯♭]?)(m|min|minor|maj|major)?$/);
  if (!match) return null;
  const note = match[1][0].toUpperCase() + match[1].slice(1).replace("♯", "#").replace("♭", "b").toUpperCase();
  const minor = /^m(in|inor)?$/.test(match[2] ?? "") && match[2] !== "maj";
  const number = (minor ? MINOR : MAJOR)[note];
  return number ? number + (minor ? "A" : "B") : null;
}

// 1 = same key, 0.9 = neighbour or relative major/minor, 0.55 = +2 "energy boost", 0 = clash, 0.4 = unknown.
export function harmonicScore(from, to) {
  const first = parseCamelot(from?.camelot ?? from);
  const second = parseCamelot(to?.camelot ?? to);
  if (!first || !second) return 0.4;
  const step = (second.number - first.number + 12) % 12;
  if (first.letter === second.letter) return step === 0 ? 1 : step === 1 || step === 11 ? 0.9 : step === 2 ? 0.55 : 0;
  return step === 0 ? 0.9 : 0;
}

// Percent tempo change needed to beat-match; half/double time counts as the same tempo.
export function tempoShiftPercent(from, to) {
  if (!Number.isFinite(from?.bpm) || !Number.isFinite(to?.bpm)) return null;
  return Math.min(...[to.bpm, to.bpm * 2, to.bpm / 2].map((bpm) => Math.abs(bpm - from.bpm) / from.bpm * 100));
}

function tempoScore(percent) {
  if (percent == null) return 0.4;
  return percent <= 1 ? 1 : percent <= 3 ? 0.85 : percent <= 5 ? 0.6 : percent <= 8 ? 0.3 : 0;
}

export function rateTransition(from, to) {
  const percent = tempoShiftPercent(from, to);
  const harmonic = harmonicScore(from, to);
  const score = harmonic * 0.55 + tempoScore(percent) * 0.45;
  return { tempoPercent: percent == null ? null : Math.round(percent * 10) / 10, harmonic, quality: score >= 0.8 ? "good" : score >= 0.5 ? "ok" : "hard" };
}

// "Deep house" is within "House": choosing a parent genre also takes its subgenres.
export function isWithinGenre(genre, ancestor) {
  let name = key(genre);
  for (let depth = 0; name && depth < 8; depth += 1) {
    if (name === key(ancestor)) return true;
    name = key(GENRE_BY_NAME.get(name)?.parent);
  }
  return false;
}

function matchesFilter(track, { minBpm, maxBpm, keys }) {
  if (Number.isFinite(minBpm) && !(track.bpm >= minBpm)) return false;
  if (Number.isFinite(maxBpm) && !(track.bpm <= maxBpm)) return false;
  if (keys?.length && !keys.some((value) => key(value) === key(track.camelot))) return false;
  return true;
}

// Manual mode: the user fixed every limit, we only filter and order (genre flow, then tempo, then key).
export function buildManualSet(tracks, options = {}) {
  const wanted = [options.genreFrom, options.genreTo].filter(Boolean);
  const rank = (track) => (options.genreFrom && isWithinGenre(track.genre, options.genreFrom) ? 0 : options.genreTo && isWithinGenre(track.genre, options.genreTo) ? 2 : 1);
  const bpm = (track) => track.bpm ?? Infinity;
  const camelot = (track) => (parseCamelot(track.camelot)?.number ?? 99) * 2 + (parseCamelot(track.camelot)?.letter === "B" ? 1 : 0);
  const orders = {
    flow: (first, second) => rank(first) - rank(second) || bpm(first) - bpm(second) || camelot(first) - camelot(second),
    bpm: (first, second) => bpm(first) - bpm(second) || camelot(first) - camelot(second),
    "bpm-desc": (first, second) => (second.bpm ?? -1) - (first.bpm ?? -1),
    key: (first, second) => camelot(first) - camelot(second) || bpm(first) - bpm(second)
  };
  const picked = tracks
    .filter((track) => (!wanted.length || wanted.some((genre) => isWithinGenre(track.genre, genre))) && matchesFilter(track, options))
    .sort(orders[options.sort] ?? orders.flow);
  return withTransitions(options.limit > 0 ? picked.slice(0, options.limit) : picked);
}

function genreFit(track, target, other, t, hasShift) {
  if (!target) return 0.5;
  if (key(track.genre) === key(target)) return 1;
  if (isWithinGenre(track.genre, target)) return 0.95;
  if (hasShift && t > 0.3 && t < 0.7 && isWithinGenre(track.genre, other)) return 0.9;
  if (getGenreFamily(track.genre) === getGenreFamily(target)) return 0.55;
  return other && isWithinGenre(track.genre, other) ? 0.35 : 0;
}

// How close a track's BPM is to where the tempo curve wants to be at this point of the set.
function tempoCurveFit(track, share, low, span) {
  if (share == null || !Number.isFinite(track.bpm)) return 0.5;
  return Math.max(0, 1 - Math.abs(track.bpm - (low + span * share)) / Math.max(span, 10));
}

// Smart mode: greedy next-track choice scored on key, tempo step, tempo curve and genre path.
export function buildSmartSet(tracks, options = {}) {
  const arc = TEMPO_ARCS[options.arc] ?? TEMPO_ARCS.flat;
  const random = options.random ?? Math.random;
  const { genreFrom, genreTo } = options;
  const hasShift = Boolean(genreTo) && key(genreTo) !== key(genreFrom);
  const families = new Set([genreFrom, genreTo].filter(Boolean).map((genre) => getGenreFamily(genre)));
  const pool = tracks.filter((track) => matchesFilter(track, options)
    && (!families.size || families.has(getGenreFamily(track.genre))));
  const count = Math.min(options.length > 0 ? options.length : 15, pool.length);
  if (!count) return withTransitions([]);

  const bpms = pool.map((track) => track.bpm).filter(Number.isFinite);
  const low = bpms.length ? Math.min(...bpms) : 0;
  const span = bpms.length ? Math.max(...bpms) - low : 0;
  const targetGenre = (t) => (hasShift ? (t < 0.5 ? genreFrom : genreTo) : genreFrom);
  const other = (t) => (hasShift ? (t < 0.5 ? genreTo : genreFrom) : null);
  const startScore = (track) => genreFit(track, genreFrom, genreTo, 0, hasShift) * 0.5 + tempoCurveFit(track, arc.at(0), low, span) * 0.5 + random() * 0.03;
  const remaining = new Set(pool);
  const first = pool.find((track) => track.id === options.startTrackId)
    ?? pool.reduce((best, track) => (startScore(track) > startScore(best) ? track : best));
  const result = [first];
  remaining.delete(first);

  while (result.length < count && remaining.size) {
    const t = result.length / Math.max(1, count - 1);
    const previous = result.at(-1);
    const lastKeys = result.slice(-2).map((track) => key(track.camelot));
    let best = null;
    let bestScore = -Infinity;
    for (const candidate of remaining) {
      let score = harmonicScore(previous, candidate) * 0.3 + tempoScore(tempoShiftPercent(previous, candidate)) * 0.25
        + tempoCurveFit(candidate, arc.at(t), low, span) * 0.2 + genreFit(candidate, targetGenre(t), other(t), t, hasShift) * 0.25;
      if (key(candidate.camelot) && lastKeys.length === 2 && lastKeys.every((value) => value === key(candidate.camelot))) score -= 0.2;
      score += random() * 0.03;
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    result.push(best);
    remaining.delete(best);
  }
  return withTransitions(result);
}

function withTransitions(list) {
  return { tracks: list, transitions: list.slice(1).map((track, index) => rateTransition(list[index], track)) };
}
