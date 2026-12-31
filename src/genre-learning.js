import { canonicalGenreName } from "./genre-taxonomy.js";

const SUGGESTION_SIMILARITY = 0.88;
const EMBEDDING_SUGGESTION_SIMILARITY = 0.86;
// The same recording with different tags or another container: its sound embedding is practically identical, so a saved label still applies.
const SAME_RECORDING_SIMILARITY = 0.985;
const AUTOMATIC_MIN_CORRECTIONS = 4;
const AUTOMATIC_MIN_SIMILARITY = 0.91;
const AUTOMATIC_MIN_AGREEMENT = 0.82;
const AUTOMATIC_MIN_MARGIN = 0.3;
export const GENRE_PROFILE_VERSION = "clap-htsat-unfused-taxonomy-v2";
export const GENRE_EMBEDDING_VERSION = "clap-htsat-unfused-audio-embedding-512-v1";

// The scanner engine prefixes file fingerprints ("engine-file-sha256-v1:<hex>"); memory stores and compares the bare hex digest.
export function learningFingerprint(value) {
  return String(value ?? "").replace(/^[a-z0-9-]+:/i, "");
}

export async function createAudioFingerprint(samples, sampleRate) {
  if (!samples?.length || !Number.isFinite(sampleRate) || sampleRate <= 0 || !globalThis.crypto?.subtle) return "";
  const stride = Math.max(1, Math.ceil(samples.length / 1_000_000));
  const bytes = new Uint8Array(12 + Math.ceil(samples.length / stride) * 2);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, sampleRate, true);
  view.setUint32(4, samples.length, true);
  view.setUint32(8, stride, true);
  let sampleOffset = 12;
  for (let index = 0; index < samples.length; index += stride) {
    const normalized = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(sampleOffset, Math.round(normalized * (normalized < 0 ? 0x8000 : 0x7fff)), true);
    sampleOffset += 2;
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

// What each source answered for this track ({ beatport: "Tech House", web: "Deep House", local: ... }); saved with the user's label
// so the server can learn which source is usually right.
export function sourceVotes(hybridResult) {
  const votes = {};
  for (const item of Array.isArray(hybridResult?.source_results) ? hybridResult.source_results : []) {
    if (item && typeof item.source === "string" && !item.error && typeof item.genre === "string" && item.genre.trim()) votes[item.source] = item.genre.trim();
  }
  return Object.keys(votes).length ? votes : null;
}

export function buildGenreLearningExample(track, kind, options = {}) {
  const profile = track?.genreResult?.profile;
  // one spelling per genre ("Afro house" and "Afro House" were two classes in the memory and split their votes)
  const primary = canonicalGenreName(String(options.primary ?? track?.genre ?? "").trim());
  const secondary = canonicalGenreName(String(options.secondary ?? track?.genreSecondary ?? "").trim());
  const source = options.source;
  if (track?.isAcapella || !track?.audioFingerprint || !primary || !profile || !["corrected", "accepted", "source"].includes(kind)) return null;
  if (kind === "source" && !["beatport", "spotify"].includes(source)) return null;
  const cleanProfile = Object.fromEntries(Object.entries(profile)
    .filter(([name, score]) => name && Number.isFinite(Number(score)) && Number(score) >= 0 && Number(score) <= 1)
    .map(([name, score]) => [name, Number(score)]));
  if (!Object.keys(cleanProfile).length) return null;
  const embeddingValues = track.genreResult?.embedding;
  const embedding = embeddingValues && typeof embeddingValues[Symbol.iterator] === "function"
    ? Array.from(embeddingValues, Number)
    : [];
  const validEmbedding = embedding.length === 512 && embedding.every(Number.isFinite) ? embedding : null;
  const bpm = Number(track.bpm);
  const artist = artistKey(track.artist);
  const votes = kind === "source" ? null : sourceVotes(track.hybridResult);
  const firstGuess = track.genreResult.offlineV2?.top?.[0]?.genre;
  return {
    fingerprint: learningFingerprint(track.audioFingerprint),
    ...(bpm >= 40 && bpm <= 260 ? { bpm: Math.round(bpm * 10) / 10 } : {}),
    ...(artist ? { artist } : {}),
    primary,
    secondary: secondary && secondary !== primary ? secondary : "",
    profile_version: GENRE_PROFILE_VERSION,
    profile: cleanProfile,
    ...(track.genreResult?.acousticFeatures?.length === 38 ? { features: track.genreResult.acousticFeatures } : {}),
    ...(validEmbedding ? { embedding_version: GENRE_EMBEDDING_VERSION, embedding: validEmbedding } : {}),
    kind,
    ...(kind !== "source" && firstGuess ? { votes: { offline: firstGuess, ...votes } } : votes ? { votes } : {}),
    ...(kind === "source" ? { source } : {})
  };
}

// First credited artist, letters/digits only: "Adam Ten, Mita Gami" -> "adamten".
export function artistKey(value) {
  const first = String(value ?? "").split(/\s*(?:,|;|&|\+|\bfeat\.?|\bft\.?|\sx\s|\bvs\.?)\s*/i)[0];
  return first.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 80);
}

// Genre is tied to tempo (afro house ~122, techno ~132) and to who made the track, so both nudge a neighbour's vote.
function contextFactor(example, context) {
  let factor = 1;
  const bpm = Number(context?.bpm);
  if (Number.isFinite(bpm) && Number.isFinite(example?.bpm)) {
    const gap = Math.min(Math.abs(bpm - example.bpm), Math.abs(bpm - example.bpm * 2), Math.abs(bpm * 2 - example.bpm));
    factor *= gap <= 4 ? 1.15 : gap <= 10 ? 0.9 : 0.55;
  }
  const artist = artistKey(context?.artist);
  if (artist && example?.artist === artist) factor *= 1.6;
  return factor;
}

function normalizeLearningGenre(value) {
  return String(value ?? "").toLocaleLowerCase().replace(/[^a-z0-9]+/g, "");
}

const BROAD_SPOTIFY_GENRES = new Set([
  "alternative", "dance", "electronic", "electronica", "house", "hiphop", "indie", "pop", "rap", "rnb", "rock", "techno", "world"
]);

export function buildApiGenreLearningExample(track, result) {
  if (!track?.audioFingerprint || !track?.genreResult?.profile || !result?.final_genre || result.genre_confidence === "low") return null;
  const sources = Array.isArray(result.source_results) ? result.source_results : [];
  const finalGenre = normalizeLearningGenre(result.final_genre);
  const beatport = sources.find((item) => item?.source === "beatport" && !item.error && item.genre);
  const beatportScore = Number(beatport?.match_score) || 0;
  if (beatport && beatportScore >= 0.82 && normalizeLearningGenre(beatport.genre) === finalGenre) {
    return buildGenreLearningExample(track, "source", { primary: beatport.genre, source: "beatport" });
  }

  const spotify = sources.find((item) => item?.source === "spotify" && !item.error && item.genre);
  const spotifyScore = Number(spotify?.match_score) || 0;
  if (!spotify || spotifyScore < 0.9) return null;
  const spotifyGenres = [...(Array.isArray(spotify.genres) ? spotify.genres : []), spotify.genre];
  const matchingGenre = spotifyGenres.find((genre) => normalizeLearningGenre(genre) === finalGenre);
  if (!matchingGenre || BROAD_SPOTIFY_GENRES.has(finalGenre)) return null;
  return buildGenreLearningExample(track, "source", { primary: matchingGenre, source: "spotify" });
}

export function canSaveGenreLearningExample(track, examples = []) {
  if (track?.genreOrigin !== "manual") return false;
  const candidate = buildGenreLearningExample(track, "corrected");
  if (!candidate) return false;
  return !(examples ?? []).some((example) => example?.kind === "corrected"
    && example.fingerprint === candidate.fingerprint
    && example.primary === candidate.primary
    && (example.secondary || "") === candidate.secondary);
}

export function canResolveGenreLocally(track) {
  if (["manual", "accepted"].includes(track?.genreOrigin)) return true;
  if (track?.genreOrigin !== "learning") return false;
  return track.genreVerified === true || ["exact", "source-exact", "automatic"].includes(track.genreResult?.learningMatch?.type);
}

export function canApplyOnlineGenre(track, confidence, fromArtistProfile = false, sources = []) {
  const reference = track?.genreResult?.offlineV2?.reference;
  if (["corrected", "accepted", "reviewed"].includes(reference?.source)) return false;
  if (track?.genreOrigin === "archive" &&
      (!["medium", "high"].includes(confidence) || fromArtistProfile ||
       !sources.some(source => source !== "local" && source !== "profile"))) return false;
  // a weak answer stays out, except the artists' Beatport style over the plain zero-shot model: on 521 of the user's labelled tracks
  // its first genre was right 3.6% of the time (Baile funk first on 87 of them), whatever confidence it reported
  return (confidence !== "low" || (fromArtistProfile && track?.genreOrigin === "model"))
    && !track?.metadataEdited
    && !track?.genreVerified
    && !["manual", "accepted"].includes(track?.genreOrigin);
}

export function mergeGenreLearningExamples(existing, incoming) {
  const examples = new Map((existing ?? []).map((example) => [example.fingerprint, example]));
  for (const example of incoming ?? []) {
    if (!example?.fingerprint) continue;
    const previous = examples.get(example.fingerprint);
    if (previous && genreExamplePriority(previous) > genreExamplePriority(example)) continue;
    const preserved = previous?.embedding?.length && !example.embedding?.length
      ? { ...example, embedding_version: previous.embedding_version, embedding: previous.embedding }
      : example;
    examples.set(example.fingerprint, preserved);
  }
  return Array.from(examples.values());
}

function genreExamplePriority(example) {
  if (example?.kind === "corrected") return 4;
  if (example?.kind === "accepted") return 3;
  if (example?.kind === "source" && example.source === "beatport") return 2;
  if (example?.kind === "source" && example.source === "spotify") return 1;
  return 0;
}

function cosineSimilarity(first, second) {
  if (!first || !second) return 0;
  const firstIsVector = Array.isArray(first) || ArrayBuffer.isView(first);
  const secondIsVector = Array.isArray(second) || ArrayBuffer.isView(second);
  if (firstIsVector || secondIsVector) {
    if (!firstIsVector || !secondIsVector || first.length !== second.length || !first.length) return 0;
    let dot = 0;
    let firstMagnitude = 0;
    let secondMagnitude = 0;
    for (let index = 0; index < first.length; index += 1) {
      const firstValue = Number(first[index]) || 0;
      const secondValue = Number(second[index]) || 0;
      dot += firstValue * secondValue;
      firstMagnitude += firstValue * firstValue;
      secondMagnitude += secondValue * secondValue;
    }
    if (!firstMagnitude || !secondMagnitude) return 0;
    return dot / Math.sqrt(firstMagnitude * secondMagnitude);
  }
  const labels = new Set([...Object.keys(first), ...Object.keys(second)]);
  let dot = 0;
  let firstMagnitude = 0;
  let secondMagnitude = 0;
  for (const label of labels) {
    const firstValue = Number(first[label]) || 0;
    const secondValue = Number(second[label]) || 0;
    dot += firstValue * secondValue;
    firstMagnitude += firstValue * firstValue;
    secondMagnitude += secondValue * secondValue;
  }
  if (!firstMagnitude || !secondMagnitude) return 0;
  return dot / Math.sqrt(firstMagnitude * secondMagnitude);
}

export function findGenreLearningMatch(profile, fingerprint, examples, embedding = null, context = null) {
  fingerprint = learningFingerprint(fingerprint);
  const exact = (examples ?? []).find((example) => example.fingerprint === fingerprint && example.kind === "corrected");
  if (exact) return { type: "exact", primary: exact.primary, secondary: exact.secondary || "", count: 1, similarity: 1 };
  const exactAccepted = (examples ?? []).find((example) => example.fingerprint === fingerprint && example.kind === "accepted");
  if (exactAccepted) return {
    type: "accepted-exact", primary: exactAccepted.primary, secondary: exactAccepted.secondary || "", count: 1,
    similarity: 1
  };
  const exactSource = (examples ?? []).find((example) => example.fingerprint === fingerprint && example.kind === "source");
  if (exactSource) return {
    type: "source-exact", primary: exactSource.primary, secondary: exactSource.secondary || "", count: 1,
    similarity: 1, source: exactSource.source
  };
  if (embedding?.length === 512 && !context?.neighbourVoteOnly) {
    // The file fingerprint is a hash of every byte, so it changes as soon as tags are written into a copy (the export does that).
    // The sound itself does not change: a confirmed track is recognised by its audio embedding as well.
    let same = null;
    for (const example of examples ?? []) {
      if (!["corrected", "accepted"].includes(example?.kind) || example.embedding_version !== GENRE_EMBEDDING_VERSION) continue;
      if (!(Array.isArray(example.embedding) || ArrayBuffer.isView(example.embedding)) || example.embedding.length !== embedding.length) continue;
      const similarity = cosineSimilarity(embedding, example.embedding);
      if (similarity >= SAME_RECORDING_SIMILARITY && (!same || example.kind === "corrected" && same.example.kind !== "corrected" || similarity > same.similarity && example.kind === same.example.kind)) same = { example, similarity };
    }
    if (same) {
      return {
        type: same.example.kind === "corrected" ? "exact" : "accepted-exact", primary: same.example.primary, secondary: same.example.secondary || "",
        count: 1, similarity: same.similarity, byAudio: true
      };
    }
  }
  const embeddingExamples = embedding?.length === 512
    ? (examples ?? []).filter((example) => example.embedding_version === GENRE_EMBEDDING_VERSION
      && (Array.isArray(example.embedding) || ArrayBuffer.isView(example.embedding))
      && example.embedding.length === embedding.length)
    : [];
  const usesEmbeddings = embeddingExamples.length > 0;
  if (!usesEmbeddings && !profile) return null;

  const candidates = usesEmbeddings
    ? embeddingExamples
    : (examples ?? []).filter((example) => example.profile_version === GENRE_PROFILE_VERSION);
  const target = usesEmbeddings ? embedding : profile;
  const threshold = usesEmbeddings ? EMBEDDING_SUGGESTION_SIMILARITY : SUGGESTION_SIMILARITY;
  const neighbors = candidates
    .filter((example) => example.fingerprint !== fingerprint)
    .map((example) => ({ example, similarity: cosineSimilarity(target, usesEmbeddings ? example.embedding : example.profile) }))
    .filter(({ similarity }) => similarity >= threshold)
    .sort((first, second) => second.similarity - first.similarity)
    .slice(0, 12);
  if (!neighbors.length) return null;

  const groups = new Map();
  for (const neighbor of neighbors) {
    // examples saved before the spelling was unified still vote for the same genre (measured on the user's memory: +4 points)
    const primary = canonicalGenreName(neighbor.example.primary);
    const secondary = canonicalGenreName(neighbor.example.secondary || "");
    const key = `${primary}\u0000${secondary}`;
    const group = groups.get(key) ?? {
      primary,
      secondary,
      count: 0,
      correctedCount: 0,
      weight: 0,
      similarity: 0
    };
    group.count += 1;
    if (["corrected", "accepted"].includes(neighbor.example.kind)) group.correctedCount += 1;
    group.weight += neighbor.similarity ** 4 * genreExampleWeight(neighbor.example) * contextFactor(neighbor.example, context);
    group.similarity += neighbor.similarity;
    groups.set(key, group);
  }
  const ranked = Array.from(groups.values()).sort((first, second) => second.weight - first.weight);
  const winner = ranked[0];
  const totalWeight = ranked.reduce((total, group) => total + group.weight, 0);
  const agreement = totalWeight ? winner.weight / totalWeight : 0;
  const averageSimilarity = winner.similarity / winner.count;
  const runnerUpWeight = ranked[1]?.weight ?? 0;
  const margin = winner.weight ? (winner.weight - runnerUpWeight) / winner.weight : 0;
  const automatic = usesEmbeddings
    && winner.correctedCount >= AUTOMATIC_MIN_CORRECTIONS
    && averageSimilarity >= AUTOMATIC_MIN_SIMILARITY
    && agreement >= AUTOMATIC_MIN_AGREEMENT
    && margin >= AUTOMATIC_MIN_MARGIN;
  return {
    ...winner,
    type: automatic ? "automatic" : "suggestion",
    agreement: Number(agreement.toFixed(3)),
    similarity: Number(averageSimilarity.toFixed(3)),
    margin: Number(margin.toFixed(3)),
    confidence: automatic ? "medium" : "low"
  };
}

function genreExampleWeight(example) {
  if (example?.kind === "corrected") return 1;
  if (example?.kind === "accepted") return 0.9;
  if (example?.kind === "source" && example.source === "beatport") return 0.65;
  if (example?.kind === "source" && example.source === "spotify") return 0.25;
  return 0;
}
