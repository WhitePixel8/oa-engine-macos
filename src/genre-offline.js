import { canonicalGenreName } from "./genre-taxonomy.js";

// Preserve the independent audio ranking for review and feedback. Metadata
// matches are provisional even when the sound model itself is confident.
export async function lookupArchive(track, result, duration, signal, online = false) {
  if (track.isAcapella || track.genreVerified || result.learningMatch || result.offlineV2?.reference ||
      ["manual", "accepted", "embedded"].includes(track.genreOrigin) || !(duration > 0) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(globalThis.location?.hostname)) return null;
  const { artist, title, fileName } = track;
  try {
    const response = await fetch("/api/genre-archive", {
      method: "POST", mode: "same-origin", redirect: "error", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist, title, fileName, duration, ...(online ? {
        online: true, bpm: track.bpm, audioGenre: result.top?.[0]?.genre, confidence: result.confidence
      } : {}) })
    });
    if (!response.ok) return null;
    const { match } = await response.json();
    if (track.artist !== artist || track.title !== title || track.fileName !== fileName ||
        !match?.genre || !Number.isInteger(match.trackId)) return null;
    return match;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

export function applyArchive(track, match) {
  if (!match || track.genreVerified || ["manual", "accepted", "embedded"].includes(track.genreOrigin)) return false;
  track.genre = match.genre;
  track.genreSecondary = match.secondary || "";
  track.genreOrigin = "archive";
  track.genreVerified = false;
  return true;
}

// The desktop scanner already enriches its own audio. Browser decoding goes to
// the same loopback service only, never to a catalogue or a remote deployment.
export async function enrichBrowserResult(result, samples, sampleRate, signal, fingerprint = "") {
  if (!samples?.length || sampleRate !== 11025 || result.embedding?.length !== 512 ||
      !["localhost","127.0.0.1","[::1]"].includes(globalThis.location?.hostname)) return;
  try {
    const body = new Blob([new Float32Array(result.embedding), samples], { type: "application/octet-stream" });
    const response = await fetch("/api/genre-profile", { method: "POST", headers: {"X-Audio-Fingerprint":fingerprint || ""}, body, signal, redirect: "error", mode: "same-origin" });
    if (response.ok) Object.assign(result, await response.json());
    else result.offlineError = "HTTP " + response.status;
  } catch (error) {
    if (signal?.aborted) throw error;
    result.offlineError = error.message;
  }
}

export function combineGenreRanks(result) {
  const model = result.offlineV2;
  if (!model?.top?.length) return;
  const base = result.top ?? [];
  const primary = model;
  const seen = new Set();
  const top = [];
  function add(item, origin) {
    if (!item?.genre) return;
    const canonical = canonicalGenreName(item.genre);
    const genre = origin === "reference" && ["reviewed", "Beatport"].includes(model?.reference?.source) ? item.genre : canonical;
    const key = canonical.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    top.push({ ...item, genre, origin });
  }
  if (model?.reference) add({ genre: model.reference.genre, score: 1, votes: 0 }, "reference");
  for (const x of primary.top.slice(0, 3)) add(x, "offline-v2");
  // Distinct sources keep their own scale. Preserve less common alternatives.

  for (const x of base.slice(0, 3)) add(x, "clap");
  const margin = top[0].score - (primary.top[1]?.score ?? 0);
  Object.assign(result, {
    zeroShotTop: base, top, confidence: primary.confidence,
    secondaryGenre: model?.reference ? model.reference.secondary : primary.secondaryGenre || "",
    agreement: model?.windows ? (model.reference ? (model.top.find(x => x.genre === model.reference.genre)?.votes ?? 0) / model.windows : model.agreement) : result.agreement,
    relativeMargin: Math.max(0, margin)
  });
}

export function describeProfile(p) {
  if (!p?.groove || !p.structure) return "";
  const pct = x => Number.isFinite(x) ? Math.round(x * 100) + "%" : "—";
  const ms = x => Number.isFinite(x) ? Math.round(x) + " мс" : "—";
  const stamp = x => Math.floor(x / 60) + ":" + String(Math.floor(x % 60)).padStart(2, "0");
  const voices = { likely: "вероятен", unlikely: "маловероятен", unknown: "неясно",
    group: "групповой", spoken: "речевой", sung: "пение" };
  const z = p.semanticZ || {};
  const tags = Object.entries({ congas: "ручные барабаны", shakers: "шейкеры", synth: "синтезаторы",
    space: "пространственный звук", broken: "ломаный ритм" }).filter(([key]) => z[key] > 1).map(([, label]) => label);
  return [
    "Бочка · атака " + ms(p.kick.attackMs) + " · длительность " + ms(p.kick.durationMs),
    "Бас · доля саба " + pct(p.bass.subShare) + " · на доле " + pct(p.bass.onKick),
    "Перкуссия · вне доли " + pct(p.percussion.syncopation) + " · триольные позиции " + pct(p.percussion.tripletShare),
    "Грув · концентрация ударов " + pct(p.groove.kickLock) + " · фаза свинга " + pct(p.groove.swingPhase),
    "Мелодия · выраженность " + pct(p.melody.prominence) + " · смена гармонии " + p.melody.harmonicChange.toFixed(2),
    "Вокал · " + voices[p.vocals.character || p.vocals.presence],
    "Энергия · RMS " + p.energy.rmsDb.toFixed(1) + " дБ · диапазон " + p.energy.dynamicRangeDb.toFixed(1) + " дБ",
    "Тембр · верхние полосы " + pct(p.soundDesign.brightness),
    tags.length ? "Возможные признаки · " + tags.join(", ") : "",
    "Секции · " + p.structure.map(e => stamp(e.start) + " " + e.type).join(" · "),
    "Приблизительная оценка по полному миксу."
  ].filter(Boolean).join("\n");
}
