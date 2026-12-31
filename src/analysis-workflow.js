export const AUDIO_ANALYSIS_TASKS = ["bpm", "key", "genre", "energy"];
export const AUTO_CUE_VERSION = 10;  // the same number as analysis/auto_cue.py VERSION: older cues count as not done, so a scan redoes them

export const TASK_LABELS = {
  bpm: "BPM",
  key: "Тональность",
  genre: "Жанр",
  energy: "Энергия",
  name: "Имя файла",
  cues: "Auto Cue"
};

export function isAnalysisTaskDone(track, task) {
  const needsGenreProfile = task === "genre"
    && ["manual", "accepted"].includes(track?.genreOrigin)
    && !(track?.audioFingerprint && track?.genreResult?.profile);
  if (needsGenreProfile) return false;
  // A completed scan of an older grid is stale even if the task still says "done".
  if (task === "cues" && track?.autoCues && !(Number(track.autoCues.version) >= AUTO_CUE_VERSION)) return false;
  if (track?.analysisTasks && Object.hasOwn(track.analysisTasks, task)) return track.analysisTasks[task] === "done";
  if (task === "cues") return track?.autoCues === null || Number(track?.autoCues?.version) >= AUTO_CUE_VERSION;
  if (!track?.analysisTasks && ["bpm", "key", "energy"].includes(task) && track?.dspAnalyzedAt) return true;
  if (task === "genre" && (track?.genreResult || track?.genreVerified)) return true;
  if (task === "name" && track?.cleanedName) return true;
  return false;
}

export function mergeAutoCues(previous, result) {
  const manual = (previous?.cues || []).filter((cue) => cue.kind === "manual");
  if (!result?.cues) {
    if (!manual.length) return null;
    // No reliable grid. Keep the DJ's positions, without exporting a guessed tempo.
    return { version: AUTO_CUE_VERSION, cues: manual };
  }
  if (!manual.length) return result;
  const automatic = result.cues.filter((cue) => !manual.some((own) =>
    own.num === cue.num || Math.abs(own.time - cue.time) < 0.05));
  return { ...result, cues: [...automatic, ...manual].sort((a, b) => a.num - b.num) };
}

export function pendingAnalysisTasks(track, tasks) {
  return tasks.filter((task) => !isAnalysisTaskDone(track, task));
}

// Finish one track before passing its evidence to the background queue.
// The enqueue callback returns immediately. Remote latency never owns a local slot.
export async function processAnalysisEntry(entry, local, enqueue, signal) {
  if (signal?.aborted) return;
  if (entry.tasks.length) await local(entry.track, entry.tasks, signal);
  if (!signal?.aborted && entry.hybridTasks?.includes("genre")) {
    entry.external = enqueue(entry.track);
  }
}

export function getTrackAnalysisState(track) {
  if (track?.analysisStatus === "analyzing") return "analyzing";
  const failedTasks = Object.entries(track?.analysisTasks ?? {}).some(([task, state]) => task !== "vocal" && state === "error");
  if (track?.analysisStatus === "error" && !failedTasks) return "error";
  if (failedTasks && !AUDIO_ANALYSIS_TASKS.some((task) => isAnalysisTaskDone(track, task))) return "error";
  if (failedTasks) return "partial";
  // A sure online genre (Beatport / the source check, medium or high) stands on its own: the plain audio model is unsure about almost every
  // sub-genre (measured on 327 labelled club tracks it named the right one in under 1% of cases), so its doubt alone does not send such
  // a track back to Needs a listen.
  const onlineSure = track?.genreOrigin === "hybrid" && Boolean(track?.hybridResult?.final_genre) && track?.hybridResult?.genre_confidence !== "low";
  if (track?.analysisStatus === "review" || (track?.genreResult?.confidence === "low" && !track?.genreVerified && !onlineSure)) return "review";
  // ...and the plain model's guess on its own is never a finished genre: it stays visible as a suggestion, the user decides by ear
  if (["model", "archive"].includes(track?.genreOrigin) && track?.genre && !track?.genreVerified && isAnalysisTaskDone(track, "genre")) return "review";
  // the genre search has finished without a sure answer (nothing found, or only a weak guess): the user decides by ear
  // the genre check is done but no final genre came out of it (the model only fills "local genre"; the final one comes from the
  // sources): the track needs the user's ear, it is not "checked"
  if (isAnalysisTaskDone(track, "genre") && !track?.genre && !track?.genreVerified) return "review";
  // (tracks searched before the flag existed: the saved result explains its genre verdict only when the genre was searched)
  const genreSearched = track?.hybridGenreChecked ?? Boolean(track?.hybridResult?.genre_evidence?.summary);
  if (genreSearched && !track?.genreVerified && track?.hybridStatus === "done"
    && (!track?.hybridResult?.final_genre || track?.hybridResult?.genre_confidence === "low")) return "review";
  if (AUDIO_ANALYSIS_TASKS.every((task) => isAnalysisTaskDone(track, task))) return "ready";
  if (AUDIO_ANALYSIS_TASKS.some((task) => isAnalysisTaskDone(track, task)) || isAnalysisTaskDone(track, "name") || isAnalysisTaskDone(track, "cues")) return "partial";
  return "unscanned";
}

export function recoverInterruptedAnalysis(track) {
  if (track?.analysisStatus !== "analyzing") return track;
  const recovered = { ...track, analysisStatus: "", currentTask: "", analysisProgress: null };
  recovered.analysisStatus = getTrackAnalysisState(recovered);
  return recovered;
}
