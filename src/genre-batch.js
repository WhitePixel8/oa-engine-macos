import { buildApiGenreLearningExample, buildGenreLearningExample } from "./genre-learning.js";

export function applyGenrePairToTracks(tracks, primaryGenre, secondaryGenre = "") {
  const primary = String(primaryGenre ?? "").trim();
  if (!primary) throw new TypeError("Для групповой разметки нужно выбрать основной жанр.");
  const secondary = String(secondaryGenre ?? "").trim();
  const normalizedSecondary = secondary && secondary !== primary ? secondary : "";
  const targets = Array.from(tracks ?? []).filter((track) => track && typeof track === "object");
  const examples = [];

  for (const track of targets) {
    const changed = track.genre !== primary || (track.genreSecondary || "") !== normalizedSecondary;
    track.genre = primary;
    track.genreSecondary = normalizedSecondary;
    track.genreOrigin = changed ? "manual" : track.genreOrigin === "manual" ? "manual" : "accepted";
    track.genreVerified = true;
    if (changed) track.genreMemoryConfirmed = false;
    track.analysisTasks ??= {};
    track.analysisTasks.genre = "done";
    track.analysisStatus = "ready";
    track.analysisError = "";
    const example = changed ? buildGenreLearningExample(track, "corrected") : null;
    if (example) examples.push(example);
  }

  return { updatedCount: targets.length, examples };
}

export function confirmGenreTracks(tracks) {
  const targets = Array.from(tracks ?? []).filter((track) => track && typeof track === "object");
  const confirmed = targets.filter((track) => String(track.genre ?? "").trim());
  const examples = [];
  let pendingCount = 0;

  for (const track of confirmed) {
    if (track.genreOrigin !== "manual") track.genreOrigin = "accepted";
    track.genreVerified = true;
    track.genreMemoryConfirmed = true;
    track.analysisStatus = "ready";
    track.analysisTasks ??= {};
    track.analysisTasks.genre = "done";
    track.hybridError = "";
    if (track.hybridStatus === "error") track.hybridStatus = "local";
    if (String(track.analysisError || "").startsWith("Гибридная сверка")) track.analysisError = "";
    const exampleKind = track.genreOrigin === "manual" ? "corrected" : "accepted";
    const example = buildGenreLearningExample(track, exampleKind);
    if (example) examples.push(example);
    else pendingCount += 1;
  }

  return {
    confirmedCount: confirmed.length,
    skippedCount: targets.length - confirmed.length,
    pendingCount,
    examples
  };
}

export function useLocalGenreTracks(tracks) {
  const targets = Array.from(tracks ?? []).filter((track) => track && typeof track === "object");
  const updatedTracks = [];
  let skippedNoPredictionCount = 0;
  let skippedProtectedCount = 0;

  for (const track of targets) {
    const primary = String(track.localGenre ?? "").trim();
    if (!primary) {
      skippedNoPredictionCount += 1;
      continue;
    }
    if (track.genreVerified || ["manual", "accepted"].includes(track.genreOrigin)) {
      skippedProtectedCount += 1;
      continue;
    }

    const secondary = String(track.localGenreSecondary ?? "").trim();
    track.genre = primary;
    track.genreSecondary = secondary && secondary !== primary ? secondary : "";
    track.genreOrigin = "model";
    track.genreVerified = false;
    track.genreMemoryConfirmed = false;
    track.analysisTasks ??= {};
    track.analysisTasks.genre = "done";
    track.hybridError = "";
    if (track.hybridStatus === "error") track.hybridStatus = "local";
    if (String(track.analysisError || "").startsWith("Гибридная сверка")) track.analysisError = "";
    updatedTracks.push(track);
  }

  return {
    updatedTracks,
    updatedCount: updatedTracks.length,
    skippedNoPredictionCount,
    skippedProtectedCount
  };
}

export function autoConfirmGenreTracks(tracks) {
  const targets = Array.from(tracks ?? []).filter((track) => track && typeof track === "object");
  const eligible = [];
  const examples = [];
  let skippedUncertainCount = 0;
  let skippedProtectedCount = 0;
  let pendingCount = 0;

  for (const track of targets) {
    if (!String(track.genre ?? "").trim() || track.genreVerified || ["manual", "accepted"].includes(track.genreOrigin)) {
      skippedProtectedCount += 1;
      continue;
    }
    if (!["model", "learning", "hybrid"].includes(track.genreOrigin)) continue;
    const confidence = track.genreOrigin === "hybrid"
      ? track.hybridResult?.genre_confidence
      : track.genreResult?.confidence;
    if (!["medium", "high"].includes(confidence)) {
      skippedUncertainCount += 1;
      continue;
    }
    eligible.push(track);
  }

  for (const track of eligible) {
    track.genreOrigin = "accepted";
    track.genreVerified = true;
    track.genreMemoryConfirmed = true;
    track.analysisStatus = "ready";
    track.analysisTasks ??= {};
    track.analysisTasks.genre = "done";
    track.hybridError = "";
    if (track.hybridStatus === "error") track.hybridStatus = "local";
    if (String(track.analysisError || "").startsWith("Гибридная сверка")) track.analysisError = "";
    const example = buildApiGenreLearningExample(track, track.hybridResult)
      || buildGenreLearningExample(track, "accepted");
    if (example) examples.push(example);
    else pendingCount += 1;
  }

  return {
    updatedTracks: eligible,
    acceptedCount: eligible.length,
    skippedUncertainCount,
    skippedProtectedCount,
    pendingCount,
    examples
  };
}
