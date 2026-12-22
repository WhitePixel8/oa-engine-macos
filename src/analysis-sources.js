export const ANALYSIS_SOURCES = Object.freeze(["local", "beatport", "spotify", "web", "acoustid"]);

// Nothing saved yet: every source is on, so a fresh start searches the internet as well as the local model.
export function migrateAnalysisSourcePreferences(savedValue) {
  try {
    const saved = JSON.parse(savedValue || "null");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      return Object.fromEntries(ANALYSIS_SOURCES.map((source) => [source, saved[source] === true]));
    }
  } catch {
    return { local: true, beatport: true, spotify: true, web: true, acoustid: true };
  }
  return { local: true, beatport: true, spotify: true, web: true, acoustid: true };
}

export function selectedAnalysisSources(preferences) {
  return ANALYSIS_SOURCES.filter((source) => preferences?.[source] === true);
}

export function remoteAnalysisSources(preferences) {
  return selectedAnalysisSources(preferences).filter((source) => source !== "local");
}

// Catalogue matches may only update genre fields.
export function catalogueTasks(tasks, preferences, genreResolved = false) {
  if (!tasks?.includes("genre") || genreResolved || !remoteAnalysisSources(preferences).length) return [];
  return ["genre"];
}
