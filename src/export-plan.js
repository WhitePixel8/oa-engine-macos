import { resolveGenreExportPath } from "./library-folders.js";

export const ACAPELLA_FOLDER = "Acapella";

function sameGenre(first, second) {
  return String(first ?? "").trim().toLocaleLowerCase() === String(second ?? "").trim().toLocaleLowerCase();
}

export function requiresGenreReview(track) {
  if (track?.isAcapella) return false;
  if (!String(track?.genre ?? "").trim()) return true;
  if (track.genreVerified) return false;
  const result = track.genreResult;
  if (!result || result.confidence === "low") return true;
  const modelGenre = result.top?.[0]?.genre;
  return track.genreOrigin === "embedded" && modelGenre && !sameGenre(track.genre, modelGenre);
}

export function exportFolderForTrack(track, libraryFolders) {
  if (track?.isAcapella) return resolveGenreExportPath(libraryFolders, ACAPELLA_FOLDER, "");
  if (requiresGenreReview(track)) return resolveGenreExportPath(libraryFolders, "", "");
  return resolveGenreExportPath(libraryFolders, track.genre, track.genreSecondary);
}

export function summarizeExportPlan(items) {
  const folders = new Map();
  let reviewCount = 0;
  let collisionCount = 0;
  for (const item of items ?? []) {
    const folder = item.relativeDirectory || "Needs review";
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
    if (item.requiresReview) reviewCount += 1;
    if (item.hadCollision) collisionCount += 1;
  }
  return {
    trackCount: (items ?? []).length,
    reviewCount,
    collisionCount,
    folders: Array.from(folders, ([name, count]) => ({ name, count })).sort((first, second) => first.name.localeCompare(second.name))
  };
}
