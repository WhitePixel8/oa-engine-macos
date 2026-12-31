import { initLibraryLayout } from "./library-layout.js";
import { CuePlayer, bindCuePad } from "./cue-player.js";
import { onLanguageChange, translate as t } from "./i18n.js";
import "./theme.js";
import "./status-bar.js";
import "./shelf-collapse.js";
import { WAVE_STYLES, bandsFromPeaks, drawBands, setWaveStyle, waveStyle } from "./waveform-render.js";
import { bindPhraseLoop, createPhraseStrip, drawBeatGrid, drawCueMarkers } from "./phrase-strip.js";
import { buildDockDetail, detailFromBands, dockDetail, dockShown, drawDockDetail, zoomDock } from "./dock-wave.js";
import { configureAudioAnalysisWorkers, runAudioBufferMeasurements } from "./audio-analysis-pool.js";
import { distributeComputeWorkers, resolveComputeWorkerCount, resolveGenreWorkerCount, resolveTrackConcurrency, resolveWaveformConcurrency, runConcurrentQueue } from "./analysis-concurrency.js";
import { createAnalysisAbortError, isAnalysisAbortError, throwIfAnalysisAborted, waitForAnalysisOrAbort } from "./analysis-abort.js";
import { monotonicProgress, progressForTask } from "./analysis-progress.js";
import { decodeAiffPcm, encodePcmWav } from "./aiff-decoder.js";
import { getOrComputeGenreAnalysis } from "./analysis-cache.js";
import { createLibraryBackup, mergeRecordsById, parseLibraryBackup } from "./backup.js";
import { isSupportedAudioFile } from "./audio-formats.js";
import { isConvertibleInput, readAudioFormat } from "./audio-format.js";
import { AUDIO_ANALYSIS_TASKS, getTrackAnalysisState, mergeAutoCues, pendingAnalysisTasks, processAnalysisEntry, recoverInterruptedAnalysis, TASK_LABELS } from "./analysis-workflow.js";
import { evaluateGenreCorrections } from "./genre-evaluation.js";
import { combineGenreRanks, enrichBrowserResult, describeProfile, lookupArchive, applyArchive } from "./genre-offline.js";
import { exportFolderForTrack, requiresGenreReview, summarizeExportPlan } from "./export-plan.js";
import { classifyAudioSamplesInWorker, configureGenreComputeMode } from "./genre-analysis-pool.js";
import { autoConfirmGenreTracks, applyGenrePairToTracks, confirmGenreTracks, useLocalGenreTracks } from "./genre-batch.js";
import { learningFingerprint, buildGenreLearningExample, canApplyOnlineGenre, canResolveGenreLocally, canSaveGenreLearningExample, findGenreLearningMatch, GENRE_EMBEDDING_VERSION, GENRE_PROFILE_VERSION, mergeGenreLearningExamples } from "./genre-learning.js";
import { GENRE_ANALYSIS_TAXONOMY, GENRE_BY_NAME, GENRE_TAXONOMY, canonicalGenreName, genreColor, genreTagSuggestions, getGenreFamily, getGenreSearchPath, searchGenres } from "./genre-taxonomy.js";
import { parseCleanName, planRenames, suggestCleanName } from "./folder-tools.js";
import { buildNameDictionary } from "./track-name-cleaner.js";
import { indexLibraryAudio, discoverGenreFolders, ensureDirectoryAtPath, foldersFromIndex, getGenreFolderSegments, normalizeGenreFolder, resolveGenreExportPath } from "./library-folders.js";
import { smoothScroll } from "./smooth-scroll.js";
import { initAccount, installAuthorPack, unloadAuthorPack } from "./account.js";
import { initSupport } from "./support.js";
import { initUpdateNotice } from "./update-notice.js";
import { initAppSettings, openAppSettings } from "./app-settings.js";
import { KEY_LABELS, syncKeyHealth, checkSourceErrors, initKeyHealth } from "./key-health.js";
import { initSpectrumMeter } from "./spectrum-meter.js";
import { initDialogWindows } from "./dialog-window.js";
import { COLLECTION_MIME, initTrackMastering } from "./track-mastering.js";
import { fileBitrateHtml, qualityBadgeHtml, requestQualityScan, scanTracks } from "./quality-scan.js";
import { initSpectrumView } from "./spectrum-view.js";
import { exchangeGenreDatabase, djBaseFolderHandle, exportRekordboxXml, measuredValues, openDjBaseFile, readDjBaseState, saveBackupToDataFolder, renameDjBaseFile, saveDjBaseResult, scanDjBase, setDjBasePath, writeDjBaseTags } from "./dj-base.js";
import { initAudioConverter } from "./audio-converter.js";
import { buildManualSet, buildSmartSet, rateTransition, TEMPO_ARCS, keyToCamelot } from "./set-builder.js";
import { renderKeyWheel } from "./key-wheel.js";
import { buildM3u8, makeCleanFolderName, scoreTransition, sortTracks } from "./library-model.js";
import { waveformSeekRatio } from "./playback-controls.js";
import { requestDesktopWaveform, requestWaveformPeaks } from "./waveform-client.js";
import { desktopAudioTagSource, fetchDesktopAudioFile, fetchDesktopAudioPrefix } from "./desktop-audio-import.js";
import { findDuplicateGroups } from "./duplicate-detection.js";
import { whyWorse } from "./audio-quality.js";
import { cleanTrackName, isAcapellaName, mergeTrackMetadata, parseFilename, readMp3Tags, writeMp3Tags } from "./metadata.js";
import { importedTagsView } from "./imported-tags.js";
import { openLibraryStore, readRecord, readRecordKeys, readRecords, removeRecord, writeRecord } from "./library-store.js";
import { createCatalogueQueue } from "./catalogue-queue.js";
import { migrateAnalysisSourcePreferences, catalogueTasks, selectedAnalysisSources } from "./analysis-sources.js";
import { normalizeProcessorCounts, processorThreadChoices } from "./compute-resources.js";

const byId = (id) => document.getElementById(id);
const desktopShell = new URLSearchParams(window.location.search).get("desktop") === "1";
const TRACK_COLUMN_IDS = ["play", "waveform", "title", "localGenre", "genre", "bpm", "key", "energy", "bitrate", "scanned", "status"];
const TRACK_COLUMN_ORDER_KEY = "the-roll-track-column-order";
const TRACK_COLUMN_WIDTHS_KEY = "the-roll-track-column-widths";
const TRACK_COLUMN_HIDDEN_KEY = "the-roll-track-hidden-columns";
const WORKFLOW_PANEL_WIDTH_KEY = "the-roll-workflow-panel-width";
const TRACK_AUDIO_TASKS = [...AUDIO_ANALYSIS_TASKS, "cues"];  // Auto Cue runs with the audio scan but is optional: a track is "ready" without it
const TRACK_COLUMN_WIDTH_LIMITS = {
  play: [36, 92], waveform: [64, 420], title: [140, 720], localGenre: [100, 560], genre: [170, 560],  // genre: narrower cut the genre names off
  bpm: [48, 120], key: [56, 160], energy: [60, 190], bitrate: [64, 160], scanned: [84, 260], status: [72, 260],
};
const TRACK_COLUMN_WIDTH_DEFAULTS = {
  play: 40, waveform: 110, title: 190, localGenre: 140, genre: 270, bpm: 54, key: 66, energy: 72, bitrate: 92, scanned: 118, status: 88,
};
const TRACK_COLUMN_LABELS = {
  play: "Play", waveform: "Волна", title: "Трек", localGenre: "Локальный жанр", genre: "Итоговый жанр", bpm: "BPM",
  key: "Key", energy: "Энергия", bitrate: "Битрейт файла", scanned: "Скан битрейта", status: "Сигнал",
};
const ANALYSIS_SOURCE_PREFERENCES_KEY = "the-roll-analysis-sources";
const AUTO_SAVE_GENRE_MEMORY_KEY = "the-roll-auto-save-genre-memory";
let autoSaveGenreMemory = localStorage.getItem(AUTO_SAVE_GENRE_MEMORY_KEY) === "true";
const analysisSourcePreferences = migrateAnalysisSourcePreferences(localStorage.getItem(ANALYSIS_SOURCE_PREFERENCES_KEY));
// Whether the user's own keys are saved on this computer (the keys themselves never come back to the page) and which tool makes audio fingerprints.
let sourceKeys = { acoustid: false, discogs: false, gemini: false, lastfm: false, fingerprintTool: null, loaded: false };


function readTrackColumnOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(TRACK_COLUMN_ORDER_KEY) || "[]");
    const order = [...new Set(saved.filter((column) => TRACK_COLUMN_IDS.includes(column)))];
    for (const column of TRACK_COLUMN_IDS) {
      if (order.includes(column)) continue;
      const insertBefore = column === "localGenre" ? order.indexOf("genre") : ["bitrate", "scanned"].includes(column) ? order.indexOf("status") : -1;
      if (insertBefore >= 0) order.splice(insertBefore, 0, column);
      else order.push(column);
    }
    return order;
  } catch {
    return [...TRACK_COLUMN_IDS];
  }
}

function readHiddenTrackColumns() {
  try {
    const saved = JSON.parse(localStorage.getItem(TRACK_COLUMN_HIDDEN_KEY) || "[]");
    const hidden = new Set(Array.isArray(saved) ? saved.filter((column) => TRACK_COLUMN_IDS.includes(column)) : []);
    if (hidden.size >= TRACK_COLUMN_IDS.length) hidden.clear(); // a damaged value must never leave the table without columns
    return hidden;
  } catch {
    return new Set();
  }
}

function readTrackColumnWidths() {
  try {
    const saved = JSON.parse(localStorage.getItem(TRACK_COLUMN_WIDTHS_KEY) || "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([column, width]) => (
      TRACK_COLUMN_WIDTH_LIMITS[column] && Number.isFinite(width)
        && width >= TRACK_COLUMN_WIDTH_LIMITS[column][0] && width <= TRACK_COLUMN_WIDTH_LIMITS[column][1]
    )));
  } catch {
    return {};
  }
}

const elements = {
  modelStatus: byId("model-status"), analyzeButton: byId("analyze-button"),
  libraryCount: byId("library-count"), allCount: byId("all-count"), hiddenCount: byId("hidden-count"), genreFilters: byId("genre-filters"), playlistList: byId("playlist-list"),
  librarySubtitle: byId("library-subtitle"), dropZone: byId("drop-zone"), genreSummary: byId("genre-summary"),
  overviewCount: byId("overview-count"), search: byId("search-tracks"), sort: byId("sort-tracks"),
  trackRows: byId("track-rows"), tableShell: document.querySelector(".track-table-shell"), noResults: byId("no-results"),
  trackScroll: byId("track-table-scroll"),
  columnReorderStatus: byId("column-reorder-status"),
  visibleCount: byId("visible-count"), selectionCount: byId("selection-count"), makeSetSelection: byId("create-set-selection"),
  editSelectedGenres: byId("edit-selected-genres"), useSelectedLocalGenres: byId("use-selected-local-genres"),
  autoSaveGenreMemory: byId("auto-save-genre-memory"),
  confirmSelectedGenres: byId("confirm-selected-genres"), bulkGenreDialog: byId("bulk-genre-dialog"),
  bulkGenreSummary: byId("bulk-genre-summary"), bulkGenreApply: byId("bulk-genre-apply"),
  saveGenreLearning: byId("save-genre-learning"),
  deleteSelectedTracks: byId("delete-selected-tracks"), clearTrackDatabase: byId("clear-track-database"),
  focusTitle: byId("focus-title"), focusArtist: byId("focus-artist"), playTrack: byId("play-track"), playTime: byId("play-time"),
  trackDuration: byId("track-duration"), playerLine: byId("player-trackline"), waveform: byId("waveform"), waveformSeek: byId("waveform-seek"),
  dockTitle: byId("dock-track-title"), dockArtist: byId("dock-track-artist"), dockPlay: byId("dock-play-track"),
  dockRestart: byId("dock-restart-track"), dockStop: byId("dock-stop-track"), dockTime: byId("dock-play-time"),
  dockDuration: byId("dock-track-duration"), dockLine: byId("dock-player-line"), dockWaveform: byId("dock-waveform"), dockCues: byId("dock-cues"), dockQuantize: byId("dock-quantize"), dockQuantizeStep: byId("dock-quantize-step"),
  waveformCaption: byId("waveform-caption"), metricSource: byId("metric-source"), metricBpm: byId("metric-bpm"),
  metricKey: byId("metric-key"), metricCamelot: byId("metric-camelot"), metricEnergy: byId("metric-energy"),
  metricEnergyLabel: byId("metric-energy-label"), genreAgreement: byId("genre-agreement"),
  confidenceNote: byId("confidence-note"), segmentList: byId("segment-list"), genreAlternatives: byId("genre-alternatives"),
  genreChoice: byId("genre-choice"), genreSecondaryChoice: byId("genre-secondary-choice"),
  genreLearningStatus: byId("genre-learning-status"), deleteOriginals: byId("delete-originals-after-export"),
  deleteOriginalsNote: byId("delete-originals-note"),
  editArtist: byId("edit-artist"), editTitle: byId("edit-title"),
  editBpm: byId("edit-bpm"), editKey: byId("edit-key"), transitionList: byId("transition-list"),
  toastRegion: byId("toast-region"), playlistDialog: byId("playlist-dialog"), playlistName: byId("playlist-name"),
  playlistPreview: byId("playlist-preview"), buildPlaylist: byId("build-playlist"),
  savePlaylist: byId("save-playlist"), fileInput: byId("file-input"), folderInput: byId("folder-input"),
  shelf: byId("library-shelf"), mobileMenu: byId("mobile-menu"), confirmDialog: byId("confirm-dialog"),
  sourceDialog: byId("source-dialog"), spotifyConnectionStatus: byId("spotify-connection-status"),
  sourceLocalEnabled: byId("source-local-enabled"), sourceBeatportEnabled: byId("source-beatport-enabled"),
  sourceSpotifyEnabled: byId("source-spotify-enabled"), sourceWebEnabled: byId("source-web-enabled"), sourceAcoustidEnabled: byId("source-acoustid-enabled"),
  sourceFeedback: byId("source-feedback"), connectSpotify: byId("connect-spotify"), disconnectSpotify: byId("disconnect-spotify"),
  spotifyBrowserChoice: byId("spotify-browser-choice"), spotifyBrowserSelect: byId("spotify-browser-select"),
  masterVolume: byId("master-volume"), masterVolumeValue: byId("master-volume-value"),
  globalVolume: byId("global-volume"), globalVolumeValue: byId("global-volume-value"),
  restartTrack: byId("restart-track"), stopTrack: byId("stop-track"), deleteSelectedTrack: byId("delete-selected-track"),
  duplicateDialog: byId("duplicate-dialog"), duplicateList: byId("duplicate-list"), removeDuplicates: byId("remove-duplicates"),
  selectDuplicates: byId("select-duplicates"), computeMode: byId("genre-compute-mode"),
  computeThreads: byId("compute-cpu-cores"), trackConcurrency: byId("track-concurrency"),
  confirmTitle: byId("confirm-title"), confirmAccept: byId("confirm-accept"),
  trackContextMenu: byId("track-context-menu"), localDataDialog: byId("local-data-dialog"),
  exportPreviewDialog: byId("export-preview-dialog"), exportPreviewSummary: byId("export-preview-summary"),
  exportPreviewFolders: byId("export-preview-folders"), exportPreviewFiles: byId("export-preview-files"),
  exportPreviewNote: byId("export-preview-note"), exportPreviewAccept: byId("export-preview-accept"),
  exportDuplicatesDialog: byId("export-duplicates-dialog"), exportDuplicatesSummary: byId("export-duplicates-summary"),
  exportDuplicatesList: byId("export-duplicates-list"), exportLogDialog: byId("export-log-dialog"),
  exportLogSummary: byId("export-log-summary"), exportLogBody: byId("export-log-body"),
  telemetryExported: byId("telemetry-exported"), telemetryDuplicates: byId("telemetry-duplicates"),
  authorPackStatus: byId("author-pack-status"), authorPackLoad: byId("author-pack-load")
};
Object.assign(elements, {
  workflowDropZone: byId("workflow-drop-zone"), analysisOptions: byId("analysis-options"),
  queueProgressLabel: byId("queue-progress-label"), queueProgressCount: byId("queue-progress-count"),
  queueProgress: byId("queue-progress"), queueProgressPercent: byId("queue-progress-percent"), queueProgressCurrent: byId("queue-progress-current"),
  telemetryState: byId("telemetry-state"), telemetryCompleted: byId("telemetry-completed"), telemetryTotal: byId("telemetry-total"),
  telemetryChart: byId("telemetry-chart"), telemetryCpu: byId("telemetry-cpu"), telemetryMemory: byId("telemetry-memory"), telemetryGpu: byId("telemetry-gpu"), telemetryGpuMemory: byId("telemetry-gpu-memory"),
  telemetryRate: byId("telemetry-rate"), telemetryWaveforms: byId("telemetry-waveforms"), telemetryAverage: byId("telemetry-average"),
  repeatSelected: byId("repeat-selected"), libraryDirectoryState: byId("library-directory-state"),
  chooseLibrary: byId("choose-library"), refreshLibrary: byId("refresh-library"), exportLibrary: byId("export-library"), exportRekordbox: byId("export-rekordbox")
});

const genresByFamily = new Map();
for (const item of GENRE_TAXONOMY) {
  const entries = genresByFamily.get(item.family) ?? [];
  entries.push(item);
  genresByFamily.set(item.family, entries);
}

const player = new CuePlayer();
let database = null;
let tracks = [];
let playlists = [];
let mediaFiles = new Map();
let mediaCacheBytes = 0;
let mediaFileIds = new Set();
const mediaFileLoads = new Map();
const MEDIA_FILE_CACHE_LIMIT = 128 * 1024 * 1024;
let audioUrls = new Map();
let selectedId = null;
let activeFilter = "all";
let sortKey = "title";
let sortDirection = 1;
// After a genre is edited in the list, the rows keep the order they had: a track whose genre was just removed must not jump to
// the other end of a genre-sorted list. Clicking a sort again lets the list re-sort.
let heldTrackOrder = null;
let trackColumnOrder = readTrackColumnOrder();
let trackColumnWidths = readTrackColumnWidths();
let searchText = "";
let selectedForSet = new Set();
let playlistPreview = [];
let playlistTransitions = [];
let analysisInProgress = false;
let trackImportInProgress = false;
let activeAnalysisController = null;
let currentAudioId = null;
let playbackRequestId = 0;
let pendingSeekRatio = null;
let pendingSeekTrackId = null;
let duplicateGroups = [];
let gpuAdapterAvailable = false;
let scannerComputeProvider = "";
let availableCpuThreads = 1;
let physicalCpuCores = 1;
let logicalCpuProcessors = 1;
let physicalCpuCoresDetected = false;
let cpuResourcesReady = false;
let activeAudioComputeBudget = null;
let scanParallelism = 1;
let lastGenreExecutionProvider = "";
const aiffPlaybackPrepared = new Set();
const localPlaybackPreparations = new Map();
const deferredAudioUrlRevocations = new Map();
const networkStopped = new WeakSet();
let spotifyConnectionPollToken = 0;
let spotifyAuthPending = false;
const waveformJobs = new Map();
const waveformQueue = [];
let waveformQueueRunning = false;
let trackRowElements = new Map();
let trackProgressElements = new Map();
let scheduledRenderFrame = null;
const waveformObserver = "IntersectionObserver" in globalThis
  ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const track = tracks.find((item) => item.id === entry.target.dataset.waveformTrack);
      if (!track) {
        waveformObserver.unobserve(entry.target);
        continue;
      }
      if (!entry.target.dataset.drawn) drawRowWaveforms(track.id);
      if (track.analysisStatus === "analyzing") continue;
      if (track.waveform?.length || track.waveformError) waveformObserver.unobserve(entry.target);
      else scheduleVisibleWaveforms();
    }
  }, { root: byId("track-table-scroll"), rootMargin: "90px 0px" })
  : null;
let draggedColumnId = null;
let inlineGenreEditor = null;
let persistenceWarningShown = false;
let libraryDirectory = null;
let libraryFolders = [];
let libraryDirectoryAccess = "unknown";
// The DJ database: its folder is a setting, its content comes from an index saved on disk (nothing is read from scratch on every start).
let djBase = { path: "", directories: [], files: [], byPath: new Map(), indexedAt: 0, busy: false, error: "" };
let genreLearningExamples = [];

let genreLearningWarningShown = false;
let queueProgress = { completed: 0, total: 0, currentTrackId: null, currentLabel: "", activeTrackIds: [] };
let analysisSession = {
  startedAt: 0,
  total: 0,
  completedTrackIds: new Set(),
  progressValue: 0,
  durations: []
};
let processMetrics = { cpu_percent: null, memory_bytes: null, process_count: 0 };
const telemetryCpuHistory = [];
const telemetryGpuHistory = [];
let telemetryPollingTimer = null;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[character]);
}

function familySlug(value) {
  return String(value ?? "other").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function genreFolderPath(track) {
  return resolveGenreExportPath(libraryFolders, track?.genre, track?.genreSecondary);
}

function genreDisplayName(track) {
  return [track?.genre, track?.genreSecondary].filter(Boolean).join(" / ");
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return hours > 0
    ? String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0") + ":" + String(remainder).padStart(2, "0")
    : String(minutes).padStart(2, "0") + ":" + String(remainder).padStart(2, "0");
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / (1024 ** index);
  return value.toFixed(index === 0 ? 0 : 1) + " " + units[index];
}

function hybridSourceNotes(result) {
  const notes = (result?.source_results || []).flatMap((source) => {
    const warnings = Array.isArray(source.metadata?.warnings) ? source.metadata.warnings : [];
    return [source.error, ...warnings].filter(Boolean).map((note) => source.source + ": " + note.slice(0, 180));
  });
  if (notes.length) return " · " + notes.slice(0, 2).join(" · ");
  return result?.sources_used?.length ? "" : " · Источники не вернули метаданные.";
}

function genreModelFailureMessage(error) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (/(?:failed to fetch|networkerror|load failed|fetch failed)/i.test(message)) {
    return "Не удалось загрузить локальные файлы жанровой модели. Проверь папки src/vendor/transformers и src/models/Xenova/clap-htsat-unfused, затем перезапусти приложение. Аудио не отправляется.";
  }
  return "Локальная жанровая модель не загрузилась: " + message + ". Проверь комплект файлов модели; аудио не отправляется.";
}

function setModelStatus(message, state = "") {
  elements.modelStatus.classList.remove("is-loading", "is-error");
  if (state) elements.modelStatus.classList.add("is-" + state);
  const statusText = elements.modelStatus.lastElementChild;
  if (statusText) statusText.textContent = message;
}

function toast(message, kind = "") {
  const node = document.createElement("div");
  node.className = "toast" + (kind ? " is-" + kind : "");
  node.textContent = message;
  elements.toastRegion.append(node);
  window.setTimeout(() => node.remove(), 5200);
}

function setSourceFeedback(message, isError = false) {
  elements.sourceFeedback.textContent = message;
  elements.sourceFeedback.classList.toggle("is-error", isError);
}

function sourceRequestError(response, result) {
  if (response.status === 404) return "Сервер O.A. Engine устарел. Перезапусти его из папки проекта: .\\Stop.ps1, затем .\\Start.ps1.";
  return result.error || "HTTP " + response.status;
}

// What the program needs from the computer (window engine, runtime libraries, model, tools): a friend's PC shows here what is missing.
async function renderComponents() {
  const list = byId("components-list");
  try {
    const response = await fetch("/api/system/components", { cache: "no-store" });
    const { components } = await response.json();
    list.innerHTML = components.map((item) => '<li data-ok="' + item.ok + '"><span aria-hidden="true">' + (item.ok ? "✓" : item.required ? "✗" : "○") + "</span><strong>"
      + escapeHtml(item.label) + "</strong><small>" + escapeHtml(item.detail) + "</small></li>").join("");
    const broken = components.filter((item) => item.required && !item.ok).length;
    byId("components-summary").textContent = broken ? "не хватает обязательных: " + broken : "всё на месте";
    setSystemStatus(broken ? "error" : "ok", broken ? "Не хватает компонентов" : "Система работает");
  } catch {
    list.innerHTML = "<li>Не удалось проверить компоненты.</li>";
    setSystemStatus("error", "Проверка не удалась");
  }
}

function setSystemStatus(state, text) {
  const pill = byId("source-system-status");
  pill.dataset.state = state;
  pill.textContent = text;
}

// «Настройки» of a source: its full explanation in a small window of its own, so the main window stays short
function wireSourceInfo() {
  const dialog = byId("source-info-dialog");
  elements.sourceDialog.addEventListener("click", (event) => {
    const button = event.target.closest("[data-source-info]");
    if (!button) return;
    let title = "";
    dialog.querySelectorAll(".source-info").forEach((block) => {
      const match = block.dataset.source === button.dataset.sourceInfo;
      block.hidden = !match;
      if (match) title = block.dataset.title;
    });
    byId("source-info-title").textContent = title;
    dialog.showModal();
  });
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  byId("components-check").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    setSystemStatus("checking", "Проверяю компоненты…");
    byId("components-summary").textContent = "проверяю…";
    await renderComponents();
    button.disabled = false;
  });
}

async function refreshSourceSettings() {
  void renderComponents();
  if (!spotifyAuthPending) {
    elements.spotifyConnectionStatus.dataset.state = "checking";
    elements.spotifyConnectionStatus.textContent = "Проверяю…";
  }
  try {
    const response = await fetch("/api/settings/sources", { cache: "no-store" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(sourceRequestError(response, result));
    sourceKeys = { acoustid: Boolean(result.keys?.acoustid), discogs: Boolean(result.keys?.discogs), gemini: Boolean(result.keys?.gemini), lastfm: Boolean(result.keys?.lastfm), fingerprintTool: result.acoustid_fingerprint_tool || null, loaded: true };
    renderAcoustidKeyStatus();
    const connected = Boolean(result.spotify_connected);
    const available = Boolean(result.spotify_auth_available);
    const flowState = result.spotify_auth_flow_state;
    const pending = spotifyAuthPending && flowState === "pending";
    const failed = flowState === "failed";
    elements.spotifyConnectionStatus.dataset.state = connected ? "connected" : pending ? "pending" : failed ? "error" : available ? "disconnected" : "unavailable";
    elements.spotifyConnectionStatus.textContent = connected ? "Подключён" : pending ? "Ожидаю вход…" : available ? "Не подключён" : "Не настроен";
    elements.connectSpotify.disabled = !available || connected || pending;
    elements.disconnectSpotify.disabled = !connected;
    setSourceFeedback(connected
      ? result.spotify_session_persisted
        ? "Аккаунт подключён через официальный Spotify OAuth. Токен защищён и сохранён локально."
        : "Аккаунт подключён до закрытия приложения; защищённое хранилище Windows недоступно, после перезапуска потребуется войти снова."
      : pending
        ? result.spotify_auth_message || "Заверши вход в браузере; приложение автоматически проверяет ответ Spotify."
        : failed
          ? result.spotify_auth_message || "Вход не завершился. Проверь браузер и повтори попытку."
      : available
        ? "Нажми «Войти через Spotify». Доступ можно отключить здесь в любой момент."
        : "Владелец приложения должен один раз задать Client ID Spotify; пользователям ключи не нужны.");
    elements.sourceFeedback.classList.toggle("is-error", !connected && failed);
    return result;
  } catch (error) {
    elements.spotifyConnectionStatus.dataset.state = "error";
    elements.spotifyConnectionStatus.textContent = "Локальный API недоступен";
    elements.connectSpotify.disabled = true;
    elements.disconnectSpotify.disabled = true;
    setSourceFeedback("Не удалось прочитать настройки: " + error.message, true);
    return null;
  }
}

async function refreshSpotifyBrowsers() {
  if (!desktopShell) return;
  try {
    const api = window.pywebview?.api;
    if (typeof api?.get_spotify_browsers !== "function") return;
    const browsers = await api.get_spotify_browsers();
    if (!Array.isArray(browsers) || !browsers.length) return;
    const previous = localStorage.getItem("the-roll-spotify-browser");
    elements.spotifyBrowserSelect.replaceChildren(...browsers.map((browser) => {
      const option = document.createElement("option");
      option.value = browser.id;
      option.textContent = browser.name;
      return option;
    }));
    elements.spotifyBrowserSelect.value = browsers.some((browser) => browser.id === previous)
      ? previous
      : "auto";
    elements.spotifyBrowserChoice.hidden = false;
  } catch {
    elements.spotifyBrowserChoice.hidden = true;
  }
}

function renderAcoustidKeyStatus(changed) {
  syncKeyHealth(sourceKeys, changed);
  byId("acoustid-tool-note").textContent = sourceKeys.fingerprintTool
    ? "Звуковой отпечаток делает " + (sourceKeys.fingerprintTool === "fpcalc" ? "fpcalc" : "FFmpeg со встроенным chromaprint") + "."
    : "Не найден инструмент для звуковых отпечатков: положи fpcalc.exe (с acoustid.org/chromaprint) в папку tools рядом с программой или установи FFmpeg с chromaprint. Без него AcoustID не работает.";
}

async function saveSourceKey(name, value) {
  try {
    const response = await fetch("/api/settings/keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, value }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "HTTP " + response.status);
    for (const key of Object.keys(KEY_LABELS)) sourceKeys[key] = Boolean(result.keys?.[key]);
    byId(name + "-key-input").value = "";
    renderAcoustidKeyStatus(name);
    toast(value ? "Ключ " + KEY_LABELS[name] + " сохранён на этом компьютере." : "Ключ " + KEY_LABELS[name] + " удалён.");
  } catch (error) {
    toast(t("Не удалось сохранить ключ:") + " " + t(error.message), "error");  // the server's reason is a known phrase too
  }
}

// Asks AcoustID right away (through the local server) who this recording is, so the web search can use the real artist and title.
async function lookupAcoustid(fingerprint, signal) {
  try {
    const response = await fetchLocal("/api/acoustid/lookup", {
      method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(fingerprint)
    });
    const result = response.ok ? await response.json() : null;
    if (result?.error) checkSourceErrors([{source:"acoustid", error:result.error}]);
    return result;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

function wordSet(text) {
  return new Set(String(text ?? "").toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1));
}

// A recognised recording replaces the names taken from the file only when they clearly disagree (junk like "track07 final").
function searchNamesFor(track, recognised) {
  const own = { fileName: track.fileName, artist: track.artist || "", title: track.title || "" };
  const meta = recognised && !recognised.error && Number(recognised.match_score) >= 0.9 ? recognised.metadata : null;
  if (!meta?.identified_title) return own;
  const known = wordSet(own.title || own.fileName);
  const found = wordSet(meta.identified_title);
  const shared = [...found].filter((word) => known.has(word)).length;
  if (found.size && shared / found.size >= 0.6) return own;
  const artist = meta.identified_artist || "";
  return { fileName: [artist, meta.identified_title].filter(Boolean).join(" - "), artist, title: meta.identified_title };
}

// Short audio fingerprint of the track for AcoustID: the server makes it from the file, only the fingerprint goes online later.
async function fingerprintTrack(track, signal) {
  if (track.acoustidFingerprint) return track.acoustidFingerprint;
  const file = await loadTrackMedia(track.id).catch(() => null);
  if (!file) return null;
  const response = await fetchLocal("/api/audio/fingerprint", {
    method: "POST", signal, body: file, headers: { "X-Audio-Extension": (track.fileName.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || "wav" }
  });
  const data = response.ok ? await response.json().catch(() => null) : null;
  if (!data?.fingerprint) return null;
  track.acoustidFingerprint = { fingerprint: data.fingerprint, duration: data.duration };
  return track.acoustidFingerprint;
}

function saveAnalysisSourcePreference(source, enabled) {
  analysisSourcePreferences[source] = Boolean(enabled);
  localStorage.setItem(ANALYSIS_SOURCE_PREFERENCES_KEY, JSON.stringify(analysisSourcePreferences));

  renderWorkflow();
}

function syncAnalysisSourceControls() {

  elements.sourceLocalEnabled.checked = analysisSourcePreferences.local;
  elements.sourceBeatportEnabled.checked = analysisSourcePreferences.beatport;
  elements.sourceSpotifyEnabled.checked = analysisSourcePreferences.spotify;
  elements.sourceWebEnabled.checked = analysisSourcePreferences.web;
  elements.sourceAcoustidEnabled.checked = analysisSourcePreferences.acoustid;
}

function finishSpotifyConnection() {
  const wasPending = spotifyAuthPending;
  spotifyAuthPending = false;
  spotifyConnectionPollToken += 1;
  elements.spotifyConnectionStatus.dataset.state = "connected";
  elements.spotifyConnectionStatus.textContent = "Подключён";
  elements.connectSpotify.disabled = true;
  elements.disconnectSpotify.disabled = false;
  elements.sourceSpotifyEnabled.checked = true;
  saveAnalysisSourcePreference("spotify", true);
  renderWorkflow();
  if (wasPending) toast("Spotify подключён. Аудио остаётся локально.");
}

async function waitForSpotifyConnection() {
  const pollToken = ++spotifyConnectionPollToken;
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline && pollToken === spotifyConnectionPollToken) {
    await new Promise((resolve) => window.setTimeout(resolve, 1400));
    const result = await refreshSourceSettings();
    if (result?.spotify_connected) {
      finishSpotifyConnection();
      return;
    }
    if (result?.spotify_auth_flow_state === "failed") {
      spotifyAuthPending = false;
      spotifyConnectionPollToken += 1;
      elements.connectSpotify.disabled = !result.spotify_auth_available;
      return;
    }
  }
  if (pollToken !== spotifyConnectionPollToken) return;
  spotifyAuthPending = false;
  const result = await refreshSourceSettings();
  elements.connectSpotify.disabled = !result?.spotify_auth_available || Boolean(result?.spotify_connected);
  setSourceFeedback("Вход ещё не завершён. Если ты закрыл страницу Spotify, нажми «Войти» и попробуй снова.", true);
}

async function refreshSpotifyStatusAfterReturn() {
  const result = await refreshSourceSettings();
  if (result?.spotify_connected && spotifyAuthPending) {
    finishSpotifyConnection();
  } else if (result?.spotify_auth_flow_state === "failed" && spotifyAuthPending) {
    spotifyAuthPending = false;
    spotifyConnectionPollToken += 1;
    elements.connectSpotify.disabled = !result.spotify_auth_available;
  }
}

async function connectSpotify() {
  const authWindow = desktopShell ? null : window.open("about:blank", "the-roll-spotify-auth", "popup,width=560,height=720");
  if (!desktopShell && !authWindow) {
    setSourceFeedback("Разреши всплывающее окно для входа в Spotify и повтори попытку.", true);
    return;
  }
  elements.connectSpotify.disabled = true;
  spotifyAuthPending = true;
  elements.spotifyConnectionStatus.dataset.state = "pending";
  elements.spotifyConnectionStatus.textContent = "Ожидаю вход…";
  setSourceFeedback("Открываю официальный вход Spotify…");
  try {
    const response = await fetch("/api/auth/spotify/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(sourceRequestError(response, result));
    if (desktopShell) {
      const api = window.pywebview?.api;
      if (typeof api?.open_spotify_login !== "function") {
        throw new Error("Мост приложения ещё загружается. Закрой окно источников, подожди секунду и попробуй снова.");
      }
      const selectedBrowser = elements.spotifyBrowserSelect.value || "auto";
      localStorage.setItem("the-roll-spotify-browser", selectedBrowser);
      await api.open_spotify_login(result.authorization_url, selectedBrowser);
      setSourceFeedback("Заверши вход в выбранном браузере. Подключение обновится автоматически после возврата.");
      void waitForSpotifyConnection();
      return;
    }
    authWindow.location.replace(result.authorization_url);
    setSourceFeedback("Продолжи вход в открывшемся окне Spotify. Пароль вводится только на сайте Spotify.");
    void waitForSpotifyConnection();
  } catch (error) {
    if (authWindow && !authWindow.closed) authWindow.close();
    spotifyAuthPending = false;
    spotifyConnectionPollToken += 1;
    elements.spotifyConnectionStatus.dataset.state = "error";
    setSourceFeedback(error.message, true);
    elements.connectSpotify.disabled = false;
  }
}

async function disconnectSpotify() {
  elements.disconnectSpotify.disabled = true;
  try {
    const response = await fetch("/api/auth/spotify/disconnect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(sourceRequestError(response, result));
    await refreshSourceSettings();
    setSourceFeedback("Spotify отключён. Сохранённый токен удалён с этого устройства.");
  } catch (error) {
    setSourceFeedback("Не удалось отключить Spotify: " + error.message, true);
    elements.disconnectSpotify.disabled = false;
  }
}

function confirmAction(message, label, { destructive = false, title = "Подтверди действие" } = {}) {
  byId("confirm-message").textContent = message;
  elements.confirmTitle.textContent = title;
  elements.confirmAccept.textContent = label;
  elements.confirmDialog.classList.toggle("is-destructive", destructive);
  elements.confirmAccept.classList.toggle("button-danger", destructive);
  elements.confirmAccept.classList.toggle("button-tape", !destructive);
  if (typeof elements.confirmDialog.showModal !== "function") return Promise.resolve(false);
  return new Promise((resolve) => {
    elements.confirmDialog.addEventListener("close", () => {
      elements.confirmDialog.classList.remove("is-destructive");
      elements.confirmAccept.classList.remove("button-danger");
      resolve(elements.confirmDialog.returnValue === "confirm");
    }, { once: true });
    elements.confirmDialog.showModal();
  });
}

// Local server hiccups surface as a bare TypeError("Failed to fetch"); retry before giving up.
async function fetchLocal(url, options = {}, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(url, options);
    } catch (error) {
      if (options.signal?.aborted || attempt >= attempts) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 200 * attempt));
    }
  }
}

function persistRecord(storeName, record) {
  if (!database) return Promise.resolve();
  return writeRecord(database, storeName, record).catch((error) => {
    if (!persistenceWarningShown) {
      persistenceWarningShown = true;
      toast("Не удалось сохранить данные браузера: " + error.message, "error");
    }
  });
}

// Genre names always use the app's own spelling ("3 Step" -> "3-Step"), so the same genre never ends up under two names or two folders.
function canonicalizeTrackGenres(track) {
  let changed = false;
  for (const field of ["genre", "genreSecondary", "localGenre", "localGenreSecondary"]) {
    if (!track[field]) continue;
    const canonical = canonicalGenreName(track[field]);
    if (canonical !== track[field]) { track[field] = canonical; changed = true; }
  }
  return changed;
}

// What a track from the DJ database has been measured for is sent back to the database index (merged with what is already there).
const djResultTimers = new Map();
const djResultSent = new Map();

function queueDjBaseResult(track) {
  if (!track.djBasePath || !djBase.path) return;
  const values = measuredValues(track);
  if (!values) return;
  const body = JSON.stringify(values);
  if (djResultSent.get(track.djBasePath) === body) return;
  window.clearTimeout(djResultTimers.get(track.djBasePath));
  djResultTimers.set(track.djBasePath, window.setTimeout(async () => {
    djResultTimers.delete(track.djBasePath);
    try {
      const entry = await saveDjBaseResult(track.djBasePath, values);
      djResultSent.set(track.djBasePath, body);
      const position = djBase.files.findIndex((item) => item.path === entry.path);
      if (position >= 0) djBase.files[position] = entry;
      djBase.byPath.set(entry.path, entry);
      if (folderView) refreshFolderViewEntry(entry);
    } catch (error) {
      console.warn("[dj-base] result not saved", error);
    }
  }, 600));
}

// The local key comes in two readings (see estimateKey): the classic profile for any music and the "edma" one for electronic music.
// Whichever fits the track's current genre is shown, so a genre found later by the web or set by hand switches it too. Only while the
// key on the track is still one of those two: a key typed by hand, from the DJ base or from a web source is left alone.
const ELECTRONIC_KEY_FAMILIES = new Set(["House", "Techno", "Breaks and bass", "Trance", "Disco and groove", "Hard dance",
  "Euro, 90s Club & Disco", "Synthwave and chiptune", "Electronic"]);

function localKeyOptions(key) {
  const pick = (reading) => ({ key: reading.key, camelot: reading.camelot, confidence: reading.confidence });
  return { general: pick(key), electronic: key.electronic?.key ? pick(key.electronic) : null };
}

function applyLocalKeyForGenre(track) {
  const options = track.localKeys;
  if (!options?.general || !options.electronic || track.metadataEdited) return;
  if (![options.general.camelot, options.electronic.camelot].includes(track.camelot)) return;
  const chosen = ELECTRONIC_KEY_FAMILIES.has(getGenreFamily(track.genre)) ? options.electronic : options.general;
  track.key = chosen.key;
  track.camelot = chosen.camelot;
}

const removedTracks = new WeakSet();
function saveTrack(track) {
  if (removedTracks.has(track)) return Promise.resolve();
  canonicalizeTrackGenres(track);
  queueDjBaseResult(track);
  if (track.djVirtual) return Promise.resolve(); // a file of the DJ base lives in its folder: only its measurements go to the base index
  const record = { ...track };
  delete record.file;
  if (["queued", "searching"].includes(record.hybridStatus)) record.hybridStatus = "";
  return persistRecord("tracks", record);
}

// A finished wave only needs saving "some time soon": saves wait until the list rests and go one track per turn, so scrolling never stalls on them.
const pendingTrackSaves = new Map();
let pendingSaveTimer = 0;

function scheduleTrackSave(track) {
  pendingTrackSaves.set(track.id, track);
  if (pendingSaveTimer) return;
  const flush = () => {
    pendingSaveTimer = 0;
    if (performance.now() - lastTrackScrollAt < 900) { pendingSaveTimer = setTimeout(flush, 600); return; }
    let count = 0;
    for (const [id,next] of pendingTrackSaves) {
      pendingTrackSaves.delete(id);
      void saveTrack(next).catch(() => {});
      if (++count >= 16) break;
    }
    if (pendingTrackSaves.size) pendingSaveTimer = setTimeout(flush, 120);
  };
  pendingSaveTimer = setTimeout(flush, 900);
}

const isBaseTrackId = (id) => String(id).startsWith("djb:");

function hasTrackMedia(id) {
  return mediaFileIds.has(id) || mediaFiles.has(id) || isBaseTrackId(id);
}

// A track shown from the DJ base has no copy in the browser: its file is read from the base when it is played or analysed (and only kept in
// the memory cache).
function loadBaseMedia(id) {
  if (mediaFileLoads.has(id)) return mediaFileLoads.get(id);
  const track = tracks.find((item) => item.id === id);
  const loading = openDjBaseFile(track?.djBasePath || id.slice(4)).then(async (record) => {
    if (track) track.importToken = record.token;
    const file = cacheTrackMedia(id, await fetchDesktopAudioFile(record));
    mediaFileIds.delete(id);
    return file;
  }).catch(() => null).finally(() => mediaFileLoads.delete(id));
  mediaFileLoads.set(id, loading);
  return loading;
}

function dropCachedMedia(id) {
  const cached = mediaFiles.get(id);
  if (!cached) return;
  mediaCacheBytes -= Number(cached.size) || 0;
  mediaFiles.delete(id);
  // its playback link goes too: a link kept the whole file in memory for good. Tracks read from disk are held in memory (not in the
  // browser store like before), so every track played stayed there: 1.7 GB after an hour of clicking around.
  const url = audioUrls.get(id);
  if (url && id !== currentAudioId) {
    URL.revokeObjectURL(url);
    audioUrls.delete(id);
    aiffPlaybackPrepared.delete(id);
  }
}

function cacheTrackMedia(id, file) {
  if (!file) return null;
  mediaFileIds.add(id);
  dropCachedMedia(id);
  mediaFiles.set(id, file);
  mediaCacheBytes += Number(file.size) || 0;
  for (const [cachedId] of mediaFiles) {
    if (mediaCacheBytes <= MEDIA_FILE_CACHE_LIMIT || mediaFiles.size <= 1) break;
    if (cachedId !== id && cachedId !== currentAudioId) dropCachedMedia(cachedId);
  }
  const track = tracks.find((item) => item.id === id);
  if (track) track.mediaMissing = false;
  return file;
}

// A track added from disk in the desktop app is a link to its file (like Rekordbox), not a copy in the browser store: the file is read
// from disk when it is played or analysed. The read token of an earlier session is renewed from the saved path.
async function renewLinkedToken(track) {
  const info = await window.pywebview?.api?.reopen_audio_file?.(track.sourcePath);
  if (!info?.token || Number(info.size) !== Number(track.fileSize)) throw new Error("Исходный файл не найден или изменился.");
  track.importToken = info.token;
}
function loadLinkedMedia(track) {
  if (desktopShell && document.body.dataset.libraryReady !== "yes") return Promise.resolve(null);
  const id = track.id;
  if (mediaFileLoads.has(id)) return mediaFileLoads.get(id);
  const entry = () => ({ token: track.importToken, name: track.fileName, size: track.fileSize, type: track.fileType, lastModified: track.lastModified });
  const renewToken = () => renewLinkedToken(track);
  const loading = (async () => {
    if (!track.importToken) await renewToken();
    try {
      return await fetchDesktopAudioFile(entry());
    } catch {
      await renewToken();
      return fetchDesktopAudioFile(entry());
    }
  })().then((file) => cacheTrackMedia(id, file)).catch(() => {
    if (document.body.dataset.libraryReady !== "yes") return null;
    mediaFileIds.delete(id);
    track.mediaMissing = true;
    updateTrackStatusCell(track);
    return null;
  }).finally(() => mediaFileLoads.delete(id));
  mediaFileLoads.set(id, loading);
  return loading;
}

function loadTrackMedia(id) {
  const cached = mediaFiles.get(id);
  if (cached) {
    mediaFiles.delete(id);
    mediaFiles.set(id, cached);
    return Promise.resolve(cached);
  }
  if (isBaseTrackId(id)) return loadBaseMedia(id);
  const linkedTrack = mediaFileIds.has(id) ? tracks.find((item) => item.id === id && item.linkedMedia) : null;
  if (linkedTrack) return loadLinkedMedia(linkedTrack);
  if (!mediaFileIds.has(id) || !database) return Promise.resolve(null);
  if (mediaFileLoads.has(id)) return mediaFileLoads.get(id);
  const loading = readRecord(database, "media", id).then((record) => {
    if (!mediaFileIds.has(id)) return null;
    if (record?.file) return cacheTrackMedia(id, record.file);
    mediaFileIds.delete(id);
    const track = tracks.find((item) => item.id === id);
    if (track) {
      track.mediaMissing = true;
      updateTrackStatusCell(track);
      void saveTrack(track);
    }
    if (selectedId === id) {
      renderDetails();
      renderPlayerDock();
    }
    return null;
  }).finally(() => mediaFileLoads.delete(id));
  mediaFileLoads.set(id, loading);
  return loading;
}

function renderGenreLearningStatus() {
  if (!elements.genreLearningStatus) return;
  const userLabelCount = manualGenreExamples().length;
  const correctedCount = genreLearningExamples.filter((example) => example?.kind === "corrected").length;
  const acceptedCount = genreLearningExamples.filter((example) => example?.kind === "accepted").length;
  const beatportCount = genreLearningExamples.filter((example) => example?.kind === "source" && example.source === "beatport").length;
  const spotifyCount = genreLearningExamples.filter((example) => example?.kind === "source" && example.source === "spotify").length;
  elements.genreLearningStatus.textContent = "Локальная база: " + genreLearningExamples.length + " примеров · " + userLabelCount + " меток пользователя (" + correctedCount + " исправлено, " + acceptedCount + " подтверждено) · "
    + beatportCount + " Beatport · " + spotifyCount + " Spotify";
  byId("export-genre-database").disabled = !genreLearningExamples.length;
  renderGenreLearningAction();
}

function manualGenreExamples() {
  return genreLearningExamples.filter((example) => ["corrected", "accepted"].includes(example?.kind));
}

async function refreshGenreMemory() {
  try {
    await loadGenreLearningExamples();
  } catch { /* keep what is already in memory */ }
}

async function loadGenreLearningExamples() {
  const response = await fetch("/api/genre-learning", { cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "Не удалось прочитать локальную память жанров.");
  genreLearningExamples = Array.isArray(payload.examples) ? payload.examples : [];

  renderGenreLearningStatus();
}

async function storeGenreLearningExamples(examples, { imported = false, authorConfirmed = false } = {}) {
  // the model learns from tracks only in «All Tracks»: genre fixes inside a genre tab of the base only move files (an imported database always goes in)
  if (baseViewOpen() && !imported) {
    if (authorConfirmed) throw new Error(t("Для обучения выберите треки во вкладке «Все треки»."));
    return;
  }
  let labChanges = null;
  const validExamples = (examples ?? []).filter((example) => ["corrected", "source", "accepted"].includes(example?.kind));
  for (let offset = 0; offset < validExamples.length; offset += 25) {
    const batch = validExamples.slice(offset, offset + 25);
    const response = await fetch("/api/genre-learning", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ examples: batch, authorConfirmed })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Не удалось сохранить жанровую память.");
    if (Number.isInteger(payload.authorChanges)) labChanges = (labChanges ?? 0) + payload.authorChanges;
    // an import re-reads the whole memory once at the end: merging and redrawing the report after every 25 examples froze the window
    if (!imported) genreLearningExamples = mergeGenreLearningExamples(genreLearningExamples, batch);
  }
  if (!imported) renderGenreLearningStatus();
  return labChanges;
}

async function removeGenreLearningExamples(fingerprints) {
  const response = await fetch("/api/genre-learning", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ remove_fingerprints: fingerprints })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "Не удалось удалить пример из жанровой памяти.");
  const forgotten = new Set(fingerprints);
  genreLearningExamples = genreLearningExamples.filter((example) => !forgotten.has(example.fingerprint));
  renderGenreLearningStatus();
  return Number(payload.removed) || 0;
}

function renderGenreLearningAction(track = selectedTrack()) {
  if (elements.saveGenreLearning) {
    const canSave = autoSaveGenreMemory && canSaveGenreLearningExample(track, genreLearningExamples);
    elements.saveGenreLearning.disabled = !canSave;
    const note = byId("genre-learning-explanation");
    if (note) {
      const example = track?.genreOrigin === "manual" ? buildGenreLearningExample(track, "corrected") : null;
      const saved = hasGenreLearningExample(example);
      note.textContent = saved
        ? "Ручная пара уже сохранена и участвует в локальном поиске похожих треков."
        : !autoSaveGenreMemory
          ? "Автосохранение выключено. Отметь трек и нажми «Подтвердить жанры», чтобы добавить метку в память."
          : track?.genreOrigin === "manual" && !example
            ? "Ручная метка сохранена у трека; пример добавится автоматически после локального анализа аудио."
            : canSave
              ? "Автосохранение включено. Уверенные метки будут добавляться после анализа."
              : "Подтверждённые метки и надёжные источники помогают локально находить похожие треки.";
    }
  }
  updateInlineGenreLearningAction();
}

function updateInlineGenreLearningAction() {
  const editor = inlineGenreEditor?.element;
  if (!editor) return;
  const track = tracks.find((item) => item.id === inlineGenreEditor.trackId);
  const button = editor.querySelector("[data-inline-genre-save-learning]");
  const note = editor.querySelector("[data-inline-genre-learning-note]");
  if (!track || !button) return;
  const primary = editor.querySelector('[data-genre-select="primary"]')?.value || "";
  const selectedSecondary = editor.querySelector('[data-genre-select="secondary"]')?.value || "";
  const secondary = primary && selectedSecondary !== primary ? selectedSecondary : "";
  const changed = track.genre !== primary || (track.genreSecondary || "") !== secondary;
  const proposedTrack = {
    ...track,
    genre: primary,
    genreSecondary: secondary,
    genreOrigin: primary ? changed ? "manual" : track.genreOrigin === "manual" ? "manual" : "accepted" : ""
  };
  const canSave = autoSaveGenreMemory && canSaveGenreLearningExample(proposedTrack, genreLearningExamples);
  button.disabled = !canSave;
  if (!note) return;
  const example = proposedTrack.genreOrigin === "manual" ? buildGenreLearningExample(proposedTrack, "corrected") : null;
  const saved = hasGenreLearningExample(example);
  note.textContent = saved
    ? "Эта ручная пара уже сохранена и используется локально."
    : !autoSaveGenreMemory
      ? "Автосохранение выключено. Для записи отметь трек и нажми «Подтвердить жанры»."
      : canSave
        ? "Автосохранение включено: уверенные результаты добавятся после анализа."
        : proposedTrack.genreOrigin === "manual" && !example
          ? "Пример добавится автоматически после локального анализа аудио."
          : "Сохраняй только жанры, которым доверяешь.";
}

function hasGenreLearningExample(candidate) {
  return Boolean(candidate && genreLearningExamples.some((item) => item.kind === candidate.kind
    && item.fingerprint === candidate.fingerprint
    && item.primary === candidate.primary
    && (item.secondary || "") === candidate.secondary
    && (item.source || "") === (candidate.source || "")));
}

async function saveManualGenreFeedback(track) {
  if (!autoSaveGenreMemory && track?.genreMemoryConfirmed !== true) return false;
  const decided = track?.genreOrigin === "manual" || (track?.genreOrigin === "accepted" && track.genreVerified);
  const example = decided ? buildGenreLearningExample(track, "corrected") : null;
  if (!example || hasGenreLearningExample(example)) return Boolean(example);
  try {
    await storeGenreLearningExamples([example]);
    return true;
  } catch (error) {
    if (!genreLearningWarningShown) {
      genreLearningWarningShown = true;
      toast("Жанр сохранён, но не удалось обновить локальную память: " + error.message, "warning");
    }
    return false;
  }
}

async function saveAcceptedGenreFeedback(track) {
  if (!autoSaveGenreMemory && track?.genreMemoryConfirmed !== true) return false;
  const example = track?.genreOrigin === "accepted" && track.genreVerified
    ? buildGenreLearningExample(track, "accepted")
    : null;
  if (!example || hasGenreLearningExample(example)) return Boolean(example);
  try {
    await storeGenreLearningExamples([example]);
    return true;
  } catch (error) {
    if (!genreLearningWarningShown) {
      genreLearningWarningShown = true;
      toast("Жанр подтверждён, но не удалось обновить локальную память: " + error.message, "warning");
    }
    return false;
  }
}

async function backfillManualGenreExamples() {
  const pending = tracks
    .filter((track) => track?.genreOrigin === "manual" && (autoSaveGenreMemory || track.genreMemoryConfirmed === true))
    .map((track) => buildGenreLearningExample(track, "corrected"))
    .filter((example) => example && !hasGenreLearningExample(example));
  if (!pending.length) return;
  try {
    await storeGenreLearningExamples(pending);
  } catch (error) {
    if (!genreLearningWarningShown) {
      genreLearningWarningShown = true;
      toast("Не удалось перенести старые ручные метки в локальную память: " + error.message, "warning");
    }
  }
}

async function rememberTrackGenre(track) {
  if (!autoSaveGenreMemory) {
    toast("Автосохранение выключено. Отметь трек и нажми «Подтвердить жанры».", "warning");
    return false;
  }
  if (!canSaveGenreLearningExample(track, genreLearningExamples)) {
    const example = track?.genreOrigin === "manual" ? buildGenreLearningExample(track, "corrected") : null;
    toast(hasGenreLearningExample(example)
      ? "Эта ручная пара уже есть в локальной памяти."
      : track?.genreOrigin === "manual"
        ? "Для локального поиска похожих треков сначала нужен анализ аудиопрофиля."
        : "Сначала измени жанр вручную и сохрани правку. Автоматический результат не считается подтверждением.", "warning");
    return hasGenreLearningExample(example);
  }
  const example = buildGenreLearningExample(track, "corrected");
  try {
    await storeGenreLearningExamples([example], { authorConfirmed: true });
    render();
    toast("Ручная пара «" + track.genre + (track.genreSecondary ? " / " + track.genreSecondary : "") + "» сохранена в локальной обучающей базе.");
    return true;
  } catch (error) {
    if (!genreLearningWarningShown) {
      genreLearningWarningShown = true;
      toast("Не удалось сохранить локальную память жанров: " + error.message, "error");
    }
    return false;
  }
}

function learnedGenreResult(example, learningMatch) {
  const top = [
    { genre: example.primary, score: 1, votes: 3 },
    ...(example.secondary ? [{ genre: example.secondary, score: 0.98, votes: 3 }] : [])
  ];
  return {
    top,
    profile: example.profile,
    embedding: example.embedding || null,
    agreement: 1,
    confidence: "high",
    margin: 1,
    relativeMargin: 1,
    secondaryGenre: example.secondary || "",
    segments: [{ label: "Сохранённая разметка", top }],
    learningMatch
  };
}

async function analyzeGenreWithMemory(track, analysis, signal = null, progressCeiling = 95) {
  throwIfAnalysisAborted(signal);
  if (!analysis?.samples?.length && !analysis?.genreResult) throw new Error("Scanner Engine не вернул результаты локальной модели.");
  track.audioFingerprint = analysis.fingerprint || "";
  const learningExamples = genreLearningExamples.filter((example) => ["corrected", "accepted", "source"].includes(example?.kind));
  const exactMatch = findGenreLearningMatch(null, track.audioFingerprint, learningExamples);
  let result;
  if (["exact", "accepted-exact", "source-exact"].includes(exactMatch?.type)) {
    const exactKind = exactMatch.type === "exact" ? "corrected" : exactMatch.type === "accepted-exact" ? "accepted" : "source";
    const example = learningExamples.find((item) => item.fingerprint === learningFingerprint(track.audioFingerprint) && item.kind === exactKind);
    result = { ...analysis.genreResult, ...learnedGenreResult(example, exactMatch) };
  } else if (analysis.genreResult) {
    result = { ...analysis.genreResult, learningMatch: null, cacheHit: false };
  } else {
    const modelVersion = "Xenova/clap-htsat-unfused-q8:" + GENRE_PROFILE_VERSION + ":" + GENRE_EMBEDDING_VERSION;
    const cached = await getOrComputeGenreAnalysis({
      fingerprint: track.audioFingerprint,
      modelVersion,
      read: (id) => database ? readRecord(database, "analysisCache", id) : Promise.resolve(null),
      write: (record) => database ? writeRecord(database, "analysisCache", record) : Promise.resolve(record),
      compute: () => classifyAudioSamplesInWorker(analysis.samples, analysis.sampleRate, (event) => reportModelProgress(event, track, progressCeiling), signal)
    });
    throwIfAnalysisAborted(signal);
    result = { ...cached.result, learningMatch: null, cacheHit: cached.cacheHit };
  }
  if (!analysis.genreResult && !result.acousticProfile) {
    await enrichBrowserResult(result, analysis.samples, analysis.sampleRate, signal, track.audioFingerprint);
  }
  if (!result.learningMatch) combineGenreRanks(result);
  result.archive = await lookupArchive(track, result, analysis.duration || track.duration, signal, analysisSourcePreferences.beatport);
  throwIfAnalysisAborted(signal);
  track.genreResult = result;
  track.analysisError = "";
  const learnedLocalGenre = ["exact", "accepted-exact", "source-exact", "automatic"].includes(result.learningMatch?.type)
    ? result.learningMatch
    : null;
  track.localGenre = learnedLocalGenre?.primary || result.top?.[0]?.genre || "";
  track.localGenreSecondary = learnedLocalGenre?.secondary || result.secondaryGenre || "";

  if (!["manual", "accepted"].includes(track.genreOrigin)) {
    const learned = result.learningMatch;
    if (["exact", "accepted-exact", "source-exact"].includes(learned?.type)) {
      track.genre = learned.primary;
      track.genreSecondary = learned.secondary || "";
      track.genreOrigin = "learning";
      track.genreVerified = true;
    } else if (learned?.type === "automatic") {
      result.modelConfidence = result.confidence;
      result.confidence = "medium";
      track.genre = learned.primary;
      track.genreSecondary = learned.secondary || "";
      track.genreOrigin = "learning";
      track.genreVerified = false;
    } else if (result.archive) {
      applyArchive(track, result.archive);
    } else if (track.genreOrigin !== "embedded" && result.top?.[0]) {
      // an unsure zero-shot guess is dropped; the personal ranking is kept even when unsure (its family is right 91% of the time)
      if (result.confidence === "low" && !result.zeroShotTop) {
        if (["model", "learning", "archive"].includes(track.genreOrigin)) {
          track.genre = "";
          track.genreSecondary = "";
        }
      } else {
        track.genre = result.top[0].genre;
        track.genreSecondary = result.secondaryGenre || "";
      }
      track.genreOrigin = "model";
      track.genreVerified = false;
    }
  }
  if (track.genreOrigin === "manual") await saveManualGenreFeedback(track);
  if (track.genreOrigin === "accepted") await saveAcceptedGenreFeedback(track);
  return result;
}

function saveGenreAnalysisEvidence(track, result) {
  if (!result?.top?.[0]) return;
  track.analysisEvidence ??= {};
  const personalChoice = result.learningMatch?.type === "automatic" ? result.learningMatch : null;
  const memorySuggestion = result.learningMatch?.type === "suggestion" ? result.learningMatch : null;
  const candidates = result.top.map((candidate) => ({
    genre: candidate.genre,
    score: candidate.score,
    votes: candidate.votes,
    family: GENRE_BY_NAME.get(String(candidate.genre).trim().toLowerCase())?.family || ""
  }));
  if (personalChoice) {
    candidates.unshift({
      genre: personalChoice.primary,
      score: personalChoice.similarity,
      votes: personalChoice.correctedCount,
      family: GENRE_BY_NAME.get(String(personalChoice.primary).trim().toLowerCase())?.family || ""
    });
  } else if (memorySuggestion) {
    candidates.push({
      genre: memorySuggestion.primary,
      score: memorySuggestion.similarity,
      votes: memorySuggestion.count,
      family: GENRE_BY_NAME.get(String(memorySuggestion.primary).trim().toLowerCase())?.family || ""
    });
  }
  track.analysisEvidence.genre = {
    value: personalChoice?.primary || result.top[0].genre,
    candidates,
    secondaryGenre: personalChoice?.secondary || result.secondaryGenre || "",
    personal: Boolean(personalChoice),
    modelConfidence: result.confidence,
    agreement: result.agreement,
    relativeMargin: result.relativeMargin
  };
}

function selectedTrack() {
  return tracks.find((track) => track.id === selectedId) ?? null;
}

let lastCheckedTrackId = null;
let openGenreFamily = null;

// 0..1: how unsure the personal model is about a track's genre (null = nothing to say: already confirmed, or not analysed yet).
const uncertaintyCache = new WeakMap();

function trackUncertainty(track) {
  if (track.genreVerified || !track.genreResult?.embedding) return null;
  return 1 - Math.max(0, Math.min(1, Number(track.genreResult.relativeMargin) || 0));
}

function visibleTracks() {
  const baseView = baseViewOpen();
  if (heldTrackOrder && heldTrackOrder.view !== heldOrderView()) heldTrackOrder = null;  // another tab / filter: sorted as usual
  // a track just edited stays in the list where it was until the tab or the order changes, even if it no longer belongs there
  const held = new Set(heldTrackOrder?.ids ?? []);
  let result = tracks.filter((track) => {
    if (held.has(track.id) && !track.hiddenInList) return true;
    // a genre tab of the base lists the files of its folders, whatever genre the track is given before the change is written
    if (baseView) {
      if (!inBaseView(track)) return false;
    } else if (activeFilter === "hidden") {
      if (!track.hiddenInList || track.djPreview) return false;
    } else if (track.hiddenInList) {
      return false;
    }
    if (!baseView && activeFilter.startsWith("family:") && getGenreFamily(track.genre) !== activeFilter.slice(7)) return false;
    if (!baseView && activeFilter.startsWith("genre:") && normalizeGenreFolder(genreFolderPath(track)) !== activeFilter.slice(6)) return false;
    if (activeFilter.startsWith("playlist:")) {
      const playlist = playlists.find((item) => item.id === activeFilter.slice(9));
      if (!playlist || !playlist.trackIds.includes(track.id)) return false;
    }
    if (searchText) {
      const searchable = [track.artist, track.title, track.album, track.genre, track.genreSecondary, track.fileName, track.key, track.camelot].join(" ").toLowerCase();
      if (!searchable.includes(searchText)) return false;
    }
    return true;
  });
  // "Нужен слух" lists the doubtful ones first (unless another order was chosen), so a few labels go where the model is least sure.
  const byDoubt = sortKey === "uncertainty" || (activeFilter === "review" && sortKey === "title");
  if (byDoubt) {

    const scores = new Map(result.map((track) => [track.id, trackUncertainty(track) ?? -1]));
    result.sort((first, second) => scores.get(second.id) - scores.get(first.id));
  } else {
    result = sortTracks(result, sortKey);
  }
  if (sortDirection < 0) result.reverse();
  if (heldTrackOrder) {
    const place = new Map(heldTrackOrder.ids.map((id, index) => [id, index]));
    const at = (track) => (place.has(track.id) ? place.get(track.id) : Number.MAX_SAFE_INTEGER);
    result.sort((first, second) => at(first) - at(second));  // stable: tracks new to the list keep their sorted order at the end
  }
  return result;
}

function heldOrderView() {
  return activeFilter + "|" + sortKey + "|" + sortDirection;
}

function holdTrackOrder() {
  if (!heldTrackOrder || heldTrackOrder.view !== heldOrderView()) heldTrackOrder = { view: heldOrderView(), ids: visibleTracks().map((track) => track.id) };
}

function trackStatus(track) {
  if (track.mediaMissing || !hasTrackMedia(track.id)) return { label: "Нужен аудиофайл", state: "error" };
  const analysisState = getTrackAnalysisState(track);
  if (analysisState === "analyzing") return { label: track.currentTask || "Анализ", state: "analyzing" };
  if (track.hybridStatus === "queued") return { label: t("Онлайн-сверка") + " · " + t("В очереди"), state: "waiting" };
  if (track.hybridStatus === "searching") return { label: "Сверка источников", state: "analyzing" };
  if (analysisState === "error" || Object.values(track.analysisTasks ?? {}).includes("error")) return { label: "Ошибка", state: "error" };
  if (track.hybridStatus === "error") return { label: "Сверка недоступна", state: "error" };
  if (analysisState === "review") return { label: "Нужен слух", state: "review" };
  if (analysisState === "ready") return { label: track.genreOrigin === "manual" ? "Ручная правка" : "Проверен", state: "ready" };
  if (analysisState === "partial") return { label: "Частично", state: "partial" };
  if (track.genre) return { label: "Тег из файла", state: "waiting" };
  return { label: "Не проверен", state: "waiting" };
}

function selectedAnalysisTasks() {
  return Array.from(elements.analysisOptions.querySelectorAll("input:checked"), (input) => input.value);
}

function renderWorkflow() {
  const activeTrackIds = queueProgress.activeTrackIds || [];
  const currentTrack = tracks.find((track) => track.id === (queueProgress.currentTrackId || activeTrackIds[0]));
  const progressTotal = analysisSession.total || queueProgress.total;
  const completedCount = analysisSession.total ? analysisSession.completedTrackIds.size : queueProgress.completed;
  const activeProgress = activeTrackIds.reduce((sum, id) => {
    const track = tracks.find((item) => item.id === id);
    return sum + Math.max(0, Math.min(1, Number(track?.analysisProgress?.value) / 100 || 0));
  }, 0);
  const calculatedProgress = Math.min(progressTotal, completedCount + activeProgress);
  analysisSession.progressValue = Math.max(analysisSession.progressValue, calculatedProgress);
  const progressValue = analysisSession.total ? analysisSession.progressValue : Math.min(queueProgress.completed, queueProgress.total);
  const hybridPending = catalogue.size;
  const stopNetwork = byId("stop-catalogue");
  stopNetwork.hidden = !hybridPending;
  stopNetwork.textContent = t("Онлайн-сверка") + " · " + hybridPending + " ×";
  stopNetwork.title = t("Остановить") + " · " + t("Онлайн-сверка");
  const ownTrackCount = tracks.reduce((count, track) => count + (track.djVirtual ? 0 : 1), 0);
  elements.queueProgress.max = Math.max(1, progressTotal);
  elements.queueProgress.value = progressValue;
  elements.queueProgressCount.textContent = progressTotal
    ? completedCount + " / " + progressTotal
    : "0 / 0";
  const progressPercent = progressTotal ? Math.round(progressValue / progressTotal * 100) : 0;
  elements.queueProgressPercent.textContent = progressPercent + "%";
  elements.queueProgress.setAttribute("aria-label", "Общий прогресс проверки треков: " + progressPercent + "%");
  elements.queueProgressLabel.textContent = analysisInProgress
    ? "Локальный анализ"
    : hybridPending ? "Онлайн-сверка"
      : queueProgress.cancelled ? "Очередь остановлена"
      : progressTotal && completedCount === progressTotal ? "Очередь завершена" : "Очередь готова";
  elements.queueProgressCurrent.textContent = analysisInProgress && currentTrack
    ? (activeTrackIds.length > 1 ? activeTrackIds.length + " трека анализируются параллельно · " : "")
      + [currentTrack.artist, currentTrack.title || currentTrack.fileName].filter(Boolean).join(" — ") + (queueProgress.currentLabel ? " · " + queueProgress.currentLabel : "")
    : hybridPending ? "Выполняется " + hybridPending + " внешних сверок."
    : ownTrackCount ? ownTrackCount + (ownTrackCount === 1 ? " трек в библиотеке" : " треков в библиотеке") : "Добавь треки, чтобы начать.";
  const listedTracks = tracks.filter(listedInView);
  elements.analyzeButton.disabled = !analysisInProgress && (trackImportInProgress || !listedTracks.length || !selectedAnalysisTasks().length);
  const needsTasks = !analysisInProgress && !trackImportInProgress && listedTracks.length > 0 && !selectedAnalysisTasks().length;
  const checkedCount = analysisInProgress ? 0 : visibleTracks().filter((track) => listedInView(track) && selectedForSet.has(track.id)).length;
  elements.analyzeButton.querySelector("span").textContent = analysisInProgress ? "Остановить анализ" : needsTasks ? "Отметь, что проверять"
    : checkedCount ? "Анализировать выбранные · " + checkedCount : "Анализировать треки";
  elements.analyzeButton.title = needsTasks ? "Отметь выше хотя бы одно: BPM, Тональность, Жанр или Энергия"
    : checkedCount ? "Будут проанализированы только отмеченные галочкой треки. Сними отметки, чтобы анализировать весь список." : "Галочек нет: будет проанализирован весь список.";
  // inside a genre folder of the base the same button scans the ticked files of that folder again, and their results can then be written
  // straight into the base
  const baseView = baseViewOpen();
  const folderChecked = baseView ? checkedCount : folderView ? folderView.selected.size : 0;
  if (folderView && !baseView && !analysisInProgress) {
    elements.analyzeButton.disabled = trackImportInProgress || !folderChecked || !selectedAnalysisTasks().length;
    elements.analyzeButton.querySelector("span").textContent = !selectedAnalysisTasks().length ? "Отметь, что проверять"
      : folderChecked ? "Анализировать выбранные · " + folderChecked : "Отметь треки в папке";
    elements.analyzeButton.title = "Будут проанализированы только отмеченные галочкой треки. Сними отметки, чтобы анализировать весь список.";
  }
  const applyBase = byId("apply-base-button");
  applyBase.hidden = !folderView;
  // in a genre tab of the base nothing ticked means: every changed track of the tab
  applyBase.disabled = analysisInProgress || (!baseView && !folderChecked);
  elements.analysisOptions.disabled = analysisInProgress;
  elements.autoSaveGenreMemory.disabled = analysisInProgress;
  elements.sourceLocalEnabled.disabled = analysisInProgress;
  elements.sourceBeatportEnabled.disabled = analysisInProgress;
  elements.sourceSpotifyEnabled.disabled = analysisInProgress;
  elements.sourceWebEnabled.disabled = analysisInProgress;
  elements.sourceAcoustidEnabled.disabled = analysisInProgress;
  elements.computeMode.querySelectorAll("button").forEach((button) => { button.disabled = analysisInProgress || (button.dataset.computeMode === "gpu" && !gpuAdapterAvailable); });
  elements.computeThreads.disabled = !cpuResourcesReady || analysisInProgress;
  elements.trackConcurrency.disabled = analysisInProgress;
  elements.repeatSelected.disabled = analysisInProgress || trackImportInProgress || !selectedTrack() || !selectedAnalysisTasks().length;
  byId("edit-selected-track").disabled = !selectedTrack();
  const removableCount = listedTracks.filter((track) => hasTrackMedia(track.id) && canRemoveOriginal(track)).length;
  const destination = exportDirectory();
  elements.exportLibrary.disabled = !mediaFileIds.size || !destination || analysisInProgress;
  elements.exportRekordbox.disabled = analysisInProgress || !tracks.some(isRekordboxReady);
  if (!removableCount) elements.deleteOriginals.checked = false;
  elements.deleteOriginals.disabled = !removableCount || analysisInProgress;
  elements.deleteOriginalsNote.textContent = removableCount
    ? removableCount + " исходников доступны для удаления (в Корзину); остальные останутся."
    : "Доступно для файлов, добавленных с диска через «Выбрать папку» или «Выбрать файлы».";
  elements.exportLibrary.querySelector("span").textContent = elements.deleteOriginals.checked
    ? "Экспортировать и удалить оригиналы"
    : "Экспортировать копии";
  elements.chooseLibrary.textContent = destination ? "Изменить папку" : "Выбрать папку";
  elements.refreshLibrary.disabled = !(libraryDirectory || djBaseConfigured()) || analysisInProgress;
  elements.libraryDirectoryState.textContent = destination
    ? (destination.viaServer ? djBase.path : destination.name) + " · " + libraryFolders.length + (libraryFolders.length === 1 ? " жанровая папка" : " жанровых папок")
      + (destination.viaServer || libraryDirectoryAccess === "granted" ? "" : " · нужно разрешение")
    : "Папка назначения не выбрана";
  // the folder came from the DJ database setting by itself: say so once, pointing at the button that changes it
  byId("library-directory-hint").hidden = !destination?.viaServer || exportHintClosed();
}

function drawTelemetryChart() {
  const canvas = elements.telemetryChart;
  const context = canvas?.getContext("2d");
  if (!context) return;
  const width = canvas.width;
  const height = canvas.height;
  const styles = getComputedStyle(document.documentElement);
  const signal = styles.getPropertyValue("--signal").trim() || "#67d8f4";
  context.clearRect(0, 0, width, height);
  context.strokeStyle = "rgba(137, 145, 173, .16)";
  context.lineWidth = 1;
  for (const position of [.25, .5, .75]) {
    context.beginPath();
    context.moveTo(0, Math.round(height * position) + .5);
    context.lineTo(width, Math.round(height * position) + .5);
    context.stroke();
  }
  const values = telemetryCpuHistory;
  if (!values.length) return;
  const points = values.map((value, index) => ({
    x: values.length === 1 ? width - 1 : index / (values.length - 1) * (width - 1),
    y: height - 3 - Math.max(0, Math.min(100, value)) / 100 * (height - 8)
  }));
  const gradient = context.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "rgba(103, 216, 244, .28)");
  gradient.addColorStop(1, "rgba(103, 216, 244, 0)");
  context.beginPath();
  context.moveTo(points[0].x, height - 2);
  for (const point of points) context.lineTo(point.x, point.y);
  context.lineTo(points.at(-1).x, height - 2);
  context.closePath();
  context.fillStyle = gradient;
  context.fill();
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const point = points[index];
    const middleX = (previous.x + point.x) / 2;
    context.quadraticCurveTo(previous.x, previous.y, middleX, (previous.y + point.y) / 2);
  }
  const last = points.at(-1);
  context.lineTo(last.x, last.y);
  context.strokeStyle = signal;
  context.lineWidth = 1.8;
  context.lineJoin = "round";
  context.lineCap = "round";
  context.stroke();
  if (telemetryGpuHistory.length > 1) {  // the graphics card, as a thin orange line over the same 0-100 % scale
    context.beginPath();
    telemetryGpuHistory.forEach((value, index) => {
      const x = index / (telemetryGpuHistory.length - 1) * (width - 1);
      const y = height - 3 - Math.max(0, Math.min(100, value)) / 100 * (height - 8);
      if (index) context.lineTo(x, y); else context.moveTo(x, y);
    });
    context.strokeStyle = "#ffab24";
    context.lineWidth = 1.2;
    context.stroke();
  }
}

// Beat trackers sometimes count a trap or rock'n'roll track at double tempo (170 instead of 85): one click halves it, and the
// Auto Cue grid with it (bars twice as long; the cue times stay). After halving the button turns into ×2 to undo.
function tempoButtonHtml(track) {
  const halved = Boolean(track.tempoHalved);
  const factor = halved ? 2 : 0.5;
  return ' <button class="tempo-half" type="button" data-tempo-track="' + escapeHtml(track.id) + '" data-tempo-factor="' + factor + '" title="'
    + (halved ? "Вернуть темп ×2" : "Темп определился вдвое больше? Разделить на 2") + '">' + (halved ? "×2" : "÷2") + "</button>";
}

async function changeTrackTempo(id, factor) {
  const track = tracks.find((item) => item.id === id);
  if (!track || !Number.isFinite(track.bpm) || ![0.5, 2].includes(factor)) return;
  track.bpm = Math.round(track.bpm * factor * 1000) / 1000;
  if (track.autoCues?.bpm) track.autoCues = { ...track.autoCues, bpm: Math.round(track.autoCues.bpm * factor * 1000) / 1000 };
  track.tempoHalved = factor === 0.5;
  track.metadataEdited = true;  // a new scan keeps the tempo the user chose
  track.analysisEvidence ??= {};
  track.analysisEvidence.bpm = { value: track.bpm, confidence: 1, manual: true };
  await saveTrack(track);
  queueDjBaseResult(track);
  scheduleRender();
  if (selectedId === id) { renderDetails(); drawDockWaveform(track); }
  toast("BPM: " + Math.round(track.bpm) + (factor === 0.5 ? " (разделён на 2)" : " (умножен на 2)"));
}

function renderTelemetryWidget() {
  if (!elements.telemetryChart) return;
  const completed = analysisSession.completedTrackIds.size;
  const total = analysisSession.total;
  const active = analysisInProgress;
  const status = active ? "АНАЛИЗ · АКТИВЕН" : catalogue.size ? "СЕТЬ · АКТИВНА"
    : total && completed === total ? "СЕССИЯ ГОТОВА" : "ОЖИДАНИЕ";
  elements.telemetryState.textContent = status;
  elements.telemetryCompleted.textContent = String(completed);
  elements.telemetryTotal.textContent = "/ " + total + (total === 1 ? " трек" : " треков");
  elements.telemetryCpu.textContent = Number.isFinite(processMetrics.cpu_percent) ? processMetrics.cpu_percent.toFixed(1) + "%" : "—";
  elements.telemetryCpu.title = (processMetrics.cpu_per_core || []).map((load, i) =>
    "CPU " + (i + 1) + " · " + load + "%").join("\n");
  if (elements.telemetryCpu.title) elements.telemetryCpu.title = "Загрузка ядер всей системы\n" + elements.telemetryCpu.title;
  const memory = Number(processMetrics.memory_bytes);
  elements.telemetryMemory.textContent = Number.isFinite(memory) && memory >= 0
    ? memory >= 1024 ** 3 ? (memory / 1024 ** 3).toFixed(1) + " ГБ" : Math.round(memory / 1024 ** 2) + " МБ"
    : "—";
  elements.telemetryGpu.textContent = Number.isFinite(processMetrics.gpu_percent) ? Math.round(processMetrics.gpu_percent) + "%" : "—";
  elements.telemetryGpu.title = processMetrics.gpu_name ? processMetrics.gpu_name + " · загрузка всей видеокарты" : "Нет данных о загрузке GPU";
  elements.telemetryGpuMemory.textContent = processMetrics.gpu_shared_memory ? "Общая" : Number.isFinite(processMetrics.gpu_memory_used_mb)
    ? (processMetrics.gpu_memory_used_mb / 1024).toFixed(1) + " / " + (processMetrics.gpu_memory_total_mb / 1024).toFixed(0) + " ГБ" : "—";
  const elapsedMinutes = analysisSession.startedAt ? Math.max(.01, (performance.now() - analysisSession.startedAt) / 60000) : 0;
  const tracksPerMinute = elapsedMinutes ? completed / elapsedMinutes : 0;
  elements.telemetryRate.textContent = tracksPerMinute ? tracksPerMinute.toFixed(1) + " / мин" : "—";
  const waveformCount = tracks.filter((track) => track.waveform?.length || track.waveformBands?.length).length;
  elements.telemetryWaveforms.textContent = waveformCount + " / " + tracks.length;
  const averageMs = analysisSession.durations.length
    ? analysisSession.durations.reduce((sum, duration) => sum + duration, 0) / analysisSession.durations.length
    : null;
  elements.telemetryAverage.textContent = Number.isFinite(averageMs) ? (averageMs / 1000).toFixed(1) + " с" : "—";
  drawTelemetryChart();
}

async function pollSystemMetrics() {
  try {
    const response = await fetch("/api/system/metrics", { cache: "no-store" });
    if (!response.ok) return;
    processMetrics = await response.json();
    if (Number.isFinite(processMetrics.cpu_percent)) {
      telemetryCpuHistory.push(processMetrics.cpu_percent);
      if (telemetryCpuHistory.length > 48) telemetryCpuHistory.shift();
    }
    if (Number.isFinite(processMetrics.gpu_percent)) {
      telemetryGpuHistory.push(processMetrics.gpu_percent);
      if (telemetryGpuHistory.length > 48) telemetryGpuHistory.shift();
    }
    renderTelemetryWidget();
  } catch {
    return;
  }
}

function startTelemetryPolling() {
  if (telemetryPollingTimer !== null) return;
  void pollSystemMetrics();
  telemetryPollingTimer = window.setInterval(() => {
    if (document.visibilityState === "visible") void pollSystemMetrics();
  }, 1500);
}

let elapsedTimer;
function beginAnalysisSession(queue) {
  const started = performance.now();
  const clock = byId("queue-elapsed");
  clearInterval(elapsedTimer);
  clock.hidden = false;
  clock.textContent = "0:00";
  elapsedTimer = setInterval(() => {
    const seconds = Math.floor((performance.now() - started) / 1000);
    clock.textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2,"0");
  },1000);
  analysisSession = {
    startedAt: performance.now(),
    total: queue.length,
    completedTrackIds: new Set(),
    progressValue: 0,
    durations: []
  };
  queueProgress = {
    phase: "local", completed: 0, total: queue.length,
    currentTrackId: null, currentLabel: "", activeTrackIds: [], cancelled: false
  };
  for (const { track } of queue) {
    track.analysisProgress = { value: 0, label: "В очереди", state: "queued" };
    updateTrackAnalysisProgress(track, 0, "В очереди", "queued");
  }
  renderTelemetryWidget();
}

function completeAnalysisSessionTrack(trackId) {
  if (!analysisSession.total || analysisSession.completedTrackIds.has(trackId)) return;
  analysisSession.completedTrackIds.add(trackId);
  const track = tracks.find((item) => item.id === trackId);
  if (Number.isFinite(track?.analysisPerformance?.totalMs)) analysisSession.durations.push(track.analysisPerformance.totalMs);
  queueProgress.completed = analysisSession.completedTrackIds.size;
  renderTelemetryWidget();
}

function syncComputeThreads() {
  elements.computeThreads.disabled = !cpuResourcesReady || analysisInProgress;
  elements.trackConcurrency.disabled = analysisInProgress;
}

function selectedComputeMode() {
  return elements.computeMode.dataset.mode || "auto";
}

function selectedCpuThreads() {
  return resolveComputeWorkerCount(elements.computeThreads.value, availableCpuThreads);
}

function selectedTrackConcurrency(queueLength = Number.POSITIVE_INFINITY, beatGrid = false) {
  return resolveTrackConcurrency(elements.trackConcurrency.value, selectedCpuThreads(), queueLength, beatGrid);
}

function selectedGenreWorkerCount(mode = selectedComputeMode(), trackCount = selectedTrackConcurrency(), localGenreSelected = true) {
  if (!localGenreSelected || genreModelUsesGpu(mode)) return 1;
  const cpuBudget = Math.max(1, Math.floor(selectedCpuThreads() / 2));
  return resolveGenreWorkerCount(trackCount, cpuBudget, globalThis.navigator?.deviceMemory);
}

function selectedAudioWorkerCount() {
  return selectedCpuThreads();
}

function renderCpuCoreOptions(preferredValue = localStorage.getItem("the-roll-cpu-core-count")) {
  const choices = processorThreadChoices(availableCpuThreads);
  const countLabel = (count) => {
    const lastTwoDigits = count % 100;
    const lastDigit = count % 10;
    const unit = lastTwoDigits >= 11 && lastTwoDigits <= 14 ? "потоков"
      : lastDigit === 1 ? "поток"
        : lastDigit >= 2 && lastDigit <= 4 ? "потока" : "потоков";
    return count + " " + unit;
  };
  elements.computeThreads.innerHTML = '<option value="auto">Авто · все потоки (' + availableCpuThreads + ')</option>'
    + choices.map((count) => '<option value="' + count + '">' + countLabel(count) + '</option>').join("");
  elements.computeThreads.value = preferredValue === "auto" || choices.includes(Number(preferredValue)) ? preferredValue : "auto";
  if (elements.computeThreads.value === "auto" && preferredValue !== null) {
    localStorage.setItem("the-roll-cpu-core-count", "auto");
  }
}

async function refreshCpuAvailability() {
  const logicalFallback = Math.max(1, Number(globalThis.navigator?.hardwareConcurrency) || 1);
  try {
    const response = await fetch("/api/system/resources", { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const resources = normalizeProcessorCounts(await response.json(), logicalFallback);
    availableCpuThreads = resources.logicalProcessors;
    physicalCpuCores = resources.physicalCores;
    logicalCpuProcessors = resources.logicalProcessors;
    physicalCpuCoresDetected = resources.physicalCoresDetected;
  } catch {
    availableCpuThreads = logicalFallback;
    physicalCpuCores = 1;
    logicalCpuProcessors = logicalFallback;
    physicalCpuCoresDetected = false;
  }
  cpuResourcesReady = true;
  renderCpuCoreOptions();
  if (!analysisInProgress) {
    configureGenreComputeMode(selectedComputeMode(), selectedGenreCpuThreads(), selectedGenreWorkerCount());
    configureAudioAnalysisWorkers(selectedAudioWorkerCount());
  }
  syncComputeThreads();
  renderWorkflow();
}

function genreModelUsesGpu(mode = selectedComputeMode()) {
  return mode === "gpu";
}

function selectedGenreCpuThreads(mode = selectedComputeMode(), trackCount = selectedTrackConcurrency(), localGenreSelected = true) {
  if (genreModelUsesGpu(mode)) return 1;
  const totalGenreCpuBudget = Math.max(1, Math.floor(selectedCpuThreads() / 2));
  return Math.max(1, Math.floor(totalGenreCpuBudget / selectedGenreWorkerCount(mode, trackCount, localGenreSelected)));
}

function audioWorkerBudget(localGenreSelected, mode = selectedComputeMode()) {
  const available = selectedAudioWorkerCount();
  if (!localGenreSelected || genreModelUsesGpu(mode)) return available;
  return Math.max(1, available - Math.max(1, Math.floor(selectedCpuThreads() / 2)));
}

function configureScanWorkerBudget(localGenreSelected, trackCount) {
  scanParallelism = trackCount;
  const mode = selectedComputeMode();
  activeAudioComputeBudget = audioWorkerBudget(localGenreSelected, mode);
  configureGenreComputeMode(
    mode,
    selectedGenreCpuThreads(mode, trackCount, localGenreSelected),
    selectedGenreWorkerCount(mode, trackCount, localGenreSelected)
  );
  configureAudioAnalysisWorkers(activeAudioComputeBudget);
}

function restoreScanWorkerBudget() {
  scanParallelism = 1;
  activeAudioComputeBudget = null;
  const mode = selectedComputeMode();
  configureGenreComputeMode(mode, selectedGenreCpuThreads(mode, 1), 1);
  configureAudioAnalysisWorkers(selectedAudioWorkerCount());
}

async function refreshGpuAvailability() {
  try {
    const response = await fetch("/api/scanner/health", { cache: "no-store" });
    if (!response.ok) throw new Error("Scanner Engine status unavailable");
    const status = await response.json();
    gpuAdapterAvailable = status.metal_available === true;
    scannerComputeProvider = gpuAdapterAvailable ? "Metal + CPU" : "CPU";
  } catch {
    gpuAdapterAvailable = false;
    scannerComputeProvider = "Scanner Engine status unavailable";
  }
  const gpuButton = elements.computeMode.querySelector('[data-compute-mode="gpu"]');
  gpuButton.disabled = analysisInProgress || !gpuAdapterAvailable;
  gpuButton.title = gpuAdapterAvailable ? "Metal рассчитывает спектр, модели работают на CPU" : "Metal недоступен";
  if (!gpuAdapterAvailable && !analysisInProgress && selectedComputeMode() === "gpu") setComputeMode("cpu", false);
  if (!analysisInProgress && selectedComputeMode() === "auto") {
    configureGenreComputeMode("auto", selectedGenreCpuThreads("auto"), selectedGenreWorkerCount("auto"));
    configureAudioAnalysisWorkers(selectedAudioWorkerCount());
  }
  syncComputeThreads();
}

function setComputeMode(mode, persist = true) {
  const normalized = ["auto", "gpu", "cpu"].includes(mode) ? mode : "auto";
  lastGenreExecutionProvider = "";
  elements.computeMode.dataset.mode = normalized;
  elements.computeMode.querySelectorAll("[data-compute-mode]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.computeMode === normalized));
  });
  if (persist) localStorage.setItem("the-roll-genre-compute-mode", normalized);
  configureGenreComputeMode(normalized, selectedGenreCpuThreads(normalized), selectedGenreWorkerCount(normalized));
  configureAudioAnalysisWorkers(selectedAudioWorkerCount());
  syncComputeThreads();
}

function renderNavigation() {
  const listedTracks = tracks.filter((track) => !track.hiddenInList);
  const hiddenTracks = tracks.filter((track) => track.hiddenInList && !track.djPreview);
  // no "Needs a listen" / "Not checked" tabs: the Status column says it in colour (orange = needs a listen, red = not checked)
  elements.libraryCount.textContent = String(listedTracks.length);
  elements.allCount.textContent = String(listedTracks.length);
  elements.hiddenCount.textContent = String(hiddenTracks.length);
  const hiddenFilter = document.querySelector('.nav-item[data-filter="hidden"]');
  hiddenFilter.hidden = hiddenTracks.length === 0 && activeFilter !== "hidden";
  if (activeFilter === "hidden" && hiddenTracks.length === 0) activeFilter = "all";
  document.querySelectorAll(".nav-item[data-filter]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.filter === activeFilter);
  });

  const visibleFolderNames = new Set(libraryFolders.map((folder) => normalizeGenreFolder(folder.path)));
  if (activeFilter.startsWith("genre:") && !visibleFolderNames.has(activeFilter.slice(6))) activeFilter = "all";
  const folderGroups = groupLibraryFolders();
  if (activeFilter.startsWith("family:") && !folderGroups.has(activeFilter.slice(7))) activeFilter = "all";
  if (activeFilter === "genres" && !libraryFolders.length) activeFilter = "all";
  const genreAll = document.querySelector(".genre-all");
  genreAll.classList.toggle("is-active", activeFilter === "genres");
  byId("genre-all-count").textContent = libraryFolders.length ? String(libraryFolders.reduce((sum, folder) => sum + folder.fileCount, 0)) : "";
  const folderItem = (folder) => {
    const filter = "genre:" + normalizeGenreFolder(folder.path);
    return '<button class="genre-item' + (activeFilter === filter ? " is-active" : "")
      + '" draggable="true" data-filter="' + escapeHtml(filter) + '" style="--genre-color:' + genreColor(folder.name.split(" - ")[0]) + '" type="button" title="' + escapeHtml(folder.path) + '">'
      + '<span class="genre-marker" aria-hidden="true"></span><span>' + escapeHtml(folder.name.split(" - ").map(canonicalGenreName).join(" - ")) + '</span><span class="nav-count">'
      + folder.fileCount + "</span></button>";
  };
  elements.genreFilters.innerHTML = libraryFolders.length
    ? Array.from(folderGroups, ([family, folders]) => {
      if (family === "Other") return folders.map(folderItem).join("");
      const filter = "family:" + family;
      const open = openGenreFamily === family;
      return '<div class="genre-group' + (open ? " is-open" : "") + '"><div class="genre-group-head">'
        + '<button class="genre-group-toggle" type="button" data-genre-toggle="' + escapeHtml(family) + '" aria-expanded="' + open
        + '" aria-label="' + (open ? "Свернуть " : "Развернуть ") + escapeHtml(family) + '"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 5 5 5-5 5"/></svg></button>'
        + '<button class="genre-item genre-group-main' + (activeFilter === filter ? " is-active" : "") + '" draggable="true" data-filter="' + escapeHtml(filter)
        + '" style="--genre-color:' + genreColor(family) + '" type="button" title="Треки жанра ' + escapeHtml(family) + ' и всех его поджанров">'
        + '<span class="genre-marker" aria-hidden="true"></span><span>' + escapeHtml(family) + '</span><span class="nav-count">'
        + folders.reduce((sum, folder) => sum + folder.fileCount, 0) + "</span></button></div>"
        + (open ? '<div class="genre-group-children">' + folders.map(folderItem).join("") + "</div>" : "") + "</div>";
    }).join("")
    : '<p class="shelf-empty">' + (djBaseConfigured() || libraryDirectory
      ? djBaseConfigured() || libraryDirectoryAccess === "granted" ? "В выбранной папке пока нет жанровых каталогов." : "Разреши доступ к выбранной папке, чтобы показать жанры."
      : "Укажи путь к диджейской базе в настройках, чтобы показать жанры.") + "</p>";

  elements.playlistList.innerHTML = playlists.length
    ? playlists.map((playlist) => '<button class="playlist-item' + (activeFilter === "playlist:" + playlist.id ? " is-active" : "")
      + '" draggable="true" data-playlist="' + escapeHtml(playlist.id) + '" type="button">'
      + '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5h12M4 9h12M4 13h8M4 17h8"/></svg>'
      + "<span>" + escapeHtml(playlist.name) + '</span><span class="nav-count">' + (playlist.trackIds.length + (playlist.libraryEntries?.length ?? 0)) + "</span></button>").join("")
    : '<p class="shelf-empty">Здесь появятся сохранённые сеты.</p>';
}

// "House" -> [Deep House, Tech House, ...]: library folders grouped under their main genre.
function groupLibraryFolders() {
  const groups = new Map();
  for (const folder of libraryFolders) {
    const family = getGenreFamily(folder.name.split(" - ")[0]);
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push(folder);
  }
  return groups;
}

function renderGenreSummary() {
  const tagged = tracks.filter((track) => !track.hiddenInList && track.genre);
  elements.overviewCount.textContent = tagged.length ? tagged.length + " с жанровой меткой" : "пока без треков";
  if (!tagged.length) {
    elements.genreSummary.innerHTML = '<div class="ruler-empty">После импорта здесь появится карта жанров</div>';
    return;
  }
  const counts = new Map();
  for (const track of tagged) {
    const label = genreDisplayName(track);
    const entry = counts.get(label) ?? { count: 0, family: getGenreFamily(track.genre), path: genreFolderPath(track) };
    entry.count += 1;
    counts.set(label, entry);
  }
  const topGenres = Array.from(counts.entries()).sort((first, second) => second[1].count - first[1].count).slice(0, 5);
  elements.genreSummary.innerHTML = topGenres.map(([genre, entry]) => {
    const suffix = entry.count === 1 ? "трек" : entry.count < 5 ? "трека" : "треков";
    return '<button class="genre-slice" data-filter="genre:' + escapeHtml(normalizeGenreFolder(entry.path)) + '" style="--genre-color:' + genreColor(entry.path.split("/").pop().split(" - ")[0])
      + '" type="button" title="Показать ' + escapeHtml(entry.path) + '"><strong>' + escapeHtml(genre) + "</strong><span>" + entry.count + " " + suffix + "</span></button>";
  }).join("");
}

function renderEnergy(track) {
  if (!Number.isFinite(track.energy)) return '<span class="energy-level">—</span>';
  const activeSticks = Math.min(4, Math.max(1, Math.ceil(track.energy / 25)));
  const sticks = [1, 2, 3, 4].map((index) => "<i" + (index <= activeSticks ? ' class="is-on"' : "") + "></i>").join("");
  return '<span class="energy-cell" aria-label="Энергия ' + track.energy + ' из 100"><span class="energy-sticks" aria-hidden="true">' + sticks
    + '</span><span class="energy-level">' + track.energy + "</span></span>";
}

function genreOriginLabel(track) {
  if (track.genreOrigin === "manual") return "ручное исправление";
  if (track.genreOrigin === "accepted") return "подтверждено";
  if (track.genreOrigin === "hybrid") {
    const labels = { beatport: "Beatport", apple: "Apple Music", discogs: "Discogs", gemini: "AI Search", traxsource: "Traxsource", bandcamp: "Bandcamp", lastfm: "Last.fm", audiodb: "TheAudioDB", profile: "Artist profile", soundcloud: "SoundCloud", spotify: "Spotify", web: "Open Web", acoustid: "AcoustID", local: "Local" };
    const sources = (track.hybridResult?.sources_used || []).map((source) => labels[source] || source);
    return sources.length ? sources.join(" + ") : "внешняя сверка";
  }
  if (track.genreOrigin === "learning") return "локальная база";
  if (track.genreOrigin === "library") return "из диджейской базы";
  if (track.genreOrigin === "model") return "локальная модель";
  if (track.genreOrigin === "archive") return "локальный каталог Beatport";
  if (track.genreOrigin === "embedded") return "тег файла";
  return track.genre ? "источник не указан" : "";
}

function renderTrackRow(track) {
  const status = trackStatus(track);
  const localGenre = track.localGenre || track.analysisEvidence?.genre?.value
    || track.genreResult?.learningMatch?.primary || track.genreResult?.top?.[0]?.genre
    || (["model", "learning"].includes(track.genreOrigin) ? track.genre : "");
  const localGenreSecondary = track.localGenre
    ? track.localGenreSecondary
    : track.analysisEvidence?.genre?.secondaryGenre || track.genreResult?.secondaryGenre || "";
  const localGenreDisplay = localGenre
    ? escapeHtml(genreDisplayName({ genre: localGenre, genreSecondary: localGenreSecondary }))
    : '<span class="genre-not-calculated">не рассчитан</span>';
  // the genre and the sub-genre are two chips; hovering one shows a small x that removes just that one, without the genre window
  const genreChip = (name, part, label) => '<span class="genre-chip' + (part === "secondary" ? " is-sub" : "") + '">'
    + '<button class="genre-label genre-edit-trigger' + (part === "secondary" ? " is-sub" : "") + '" data-edit-genre type="button" style="--genre-color:' + genreColor(name)
    + '" aria-label="Изменить жанр: ' + escapeHtml(genreDisplayName(track)) + '" title="'
    + (part === "secondary" ? "Поджанр · нажми, чтобы изменить" : "Основной жанр · нажми, чтобы изменить") + '">'
    + (part === "secondary" ? '<small class="genre-chip-kind">под</small>' : "") + escapeHtml(name)
    + (part === "primary" ? '<svg class="genre-edit-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4"/></svg>' : "") + "</button>"
    + '<button class="genre-chip-remove" type="button" data-remove-genre="' + part + '" title="' + label + '" aria-label="' + label + '">'
    + '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="m2.5 2.5 5 5m0-5-5 5"/></svg></button></span>';
  const genreButton = track.genre
    ? '<span class="genre-chips">' + genreChip(track.genre, "primary", "Убрать жанр")
      + (track.genreSecondary ? genreChip(track.genreSecondary, "secondary", "Убрать поджанр") : "") + "</span>"
    : '<button class="genre-label genre-edit-trigger is-blank" data-edit-genre type="button" aria-label="Назначить жанр" title="Нажми, чтобы назначить жанр">не задан'
      + '<svg class="genre-edit-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4"/></svg></button>';
  const originLabel = genreOriginLabel(track);
  const swapButton = track.genre && track.genreSecondary
    ? '<button class="genre-swap" type="button" data-swap-genre title="Поменять основной жанр и поджанр местами" aria-label="Поменять основной жанр и поджанр местами">'
      + '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 8a6 6 0 0 1 10.2-3.6L16 6M16 12a6 6 0 0 1-10.2 3.6L4 14M16 2.5V6h-3.5M4 17.5V14h3.5"/></svg></button>'
    : "";
  const genre = '<div class="genre-result-cell">' + genreButton + swapButton
    + (track.isAcapella ? '<span class="type-badge">Акапелла</span>' : "")
    + (originLabel ? '<small class="genre-origin-note">' + escapeHtml(originLabel) + '</small>' : "") + "</div>";
    const isChecked = selectedForSet.has(track.id);
  const isSelected = selectedId === track.id;
  const isPlaying = currentAudioId === track.id && !player.paused;
  const title = track.title || track.fileName;
  const progressValue = Math.max(0, Math.min(100, Number(track.analysisProgress?.value) || (status.state === "ready" ? 100 : 0)));
  const progressLabel = track.analysisProgress?.label || (status.state === "ready" ? "Анализ завершён" : "Ожидает анализа");
  return '<tr class="track-row' + (isSelected ? " is-selected" : "") + '" data-track="' + escapeHtml(track.id) + '" aria-selected="' + isSelected + '">'
    + '<td class="check-cell"><label class="track-check-target" title="Отметить трек"><input class="track-check" type="checkbox" data-select-track="' + escapeHtml(track.id) + '" aria-label="Отметить '
    + escapeHtml(title) + " для групповой разметки, сета или удаления\"" + (isChecked ? " checked" : "") + "></label></td>"
    + '<td data-column="play"><button class="row-play' + (isPlaying ? " is-playing" : "") + '" data-play-track="' + escapeHtml(track.id) + '" type="button" aria-label="'
    + (isPlaying ? "Приостановить " : "Воспроизвести ") + escapeHtml(title) + '"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="'
    + (isPlaying ? "M6 4h3v12H6zM12 4h3v12h-3z" : "m7 4 9 6-9 6z") + '"/></svg></button></td>'
    + '<td data-column="waveform" class="track-wave-cell"><canvas class="row-waveform" data-waveform-track="' + escapeHtml(track.id)
    + '" width="128" height="34" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="1000" aria-valuenow="0" aria-valuetext="00:00 из ' + escapeHtml(formatDuration(track.duration))
    + '" title="Нажми или используй стрелки для перемотки" aria-label="Перемотка по волне: ' + escapeHtml(title) + '"></canvas></td>'
    + '<td data-column="title" class="track-name-cell"><span class="track-title">' + escapeHtml(title) + '</span><span class="track-artist">'
    + escapeHtml(track.artist || track.album || "Артист не указан") + "</span></td>"
    + '<td data-column="localGenre"><span class="local-genre-label">' + localGenreDisplay + '</span></td>'
    + '<td data-column="genre">' + genre + '</td><td data-column="bpm" class="numeric-value">' + (Number.isFinite(track.bpm) ? Math.round(track.bpm) + tempoButtonHtml(track) : "—")
    + '</td><td data-column="key" class="key-value">' + escapeHtml(track.camelot || track.key || "—") + '</td><td data-column="energy">' + renderEnergy(track)
    + '</td><td data-column="bitrate" class="bitrate-cell">' + bitrateCellHtml(track)
    + '</td><td data-column="scanned" class="scan-cell">' + qualityBadgeHtml(track, escapeHtml)
    + '</td><td data-column="status"><span class="signal-status" data-status="' + status.state + '">' + status.label + '</span></td>'
    + '<td class="row-action-cell"><div class="row-actions"><button class="row-remove" data-track-menu="' + escapeHtml(track.id)
    + '" type="button" aria-haspopup="menu" aria-label="Действия с треком ' + escapeHtml(title) + '" title="Действия с треком"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="16" cy="10" r="1"/></svg></button></div></td></tr>'
    + '<tr class="track-progress-row" data-progress-state="' + escapeHtml(track.analysisProgress?.state || "idle") + '" data-track-progress-for="' + escapeHtml(track.id)
    + '"><td colspan="13"><div class="track-progress-meta"><span class="track-progress-label">' + escapeHtml(progressLabel) + '</span><strong class="track-progress-percent">'
    + Math.round(progressValue) + '%</strong></div><progress class="track-analysis-progress" max="100" value="' + progressValue + '" aria-label="Прогресс анализа ' + escapeHtml(title)
    + ' · ' + Math.round(progressValue) + '% · ' + escapeHtml(progressLabel) + '" title="' + escapeHtml(progressLabel) + '"></progress></td></tr>';
}

// Moving cells re-inserts them (layout, and the translator treats every moved cell as new), so only parents whose order really differs are touched.
function setChildOrder(parent, ordered) {
  const current = Array.from(parent.children);
  if (current.length === ordered.length && current.every((child, index) => child === ordered[index])) return;
  parent.replaceChildren(...ordered);
}

function applyTrackColumnOrder() {
  const header = document.querySelector(".track-table thead tr");
  const headerCells = new Map(Array.from(header.children).filter((cell) => cell.dataset.column).map((cell) => [cell.dataset.column, cell]));
  const selectionCell = header.querySelector(".check-cell");
  const actionsCell = header.querySelector(".row-action-cell");
  setChildOrder(header, [selectionCell, ...trackColumnOrder.map((column) => headerCells.get(column)).filter(Boolean), actionsCell]);
  const columnGroup = byId("track-column-group");
  const columns = new Map(Array.from(columnGroup.querySelectorAll("col[data-column]")).map((column) => [column.dataset.column, column]));
  const fixedColumns = new Map(Array.from(columnGroup.querySelectorAll("col[data-fixed-column]")).map((column) => [column.dataset.fixedColumn, column]));
  setChildOrder(columnGroup, [fixedColumns.get("selection"), ...trackColumnOrder.map((column) => columns.get(column)).filter(Boolean), fixedColumns.get("actions")]);
  for (const row of elements.trackRows.querySelectorAll(".track-row")) {
    const cells = new Map(Array.from(row.children).filter((cell) => cell.dataset.column).map((cell) => [cell.dataset.column, cell]));
    const selectionCell = row.querySelector(".check-cell");
    const actionsCell = row.querySelector(".row-action-cell");
    setChildOrder(row, [selectionCell, ...trackColumnOrder.map((column) => cells.get(column)).filter(Boolean), actionsCell]);
  }
  applyTrackColumnWidths();
}

function ensureTrackColumnResizeHandle(cell) {
  if (cell.querySelector(".column-resize-handle")) return;
  const column = cell.dataset.column;
  const handle = document.createElement("button");
  handle.className = "column-resize-handle";
  handle.type = "button";
  handle.setAttribute("aria-label", "Изменить ширину колонки «" + TRACK_COLUMN_LABELS[column] + "»");
  handle.title = "Перетащи линию, чтобы изменить ширину";
  cell.append(handle);
}

function applyTrackColumnWidths() {
  renderTrackColumnWidths();
  const header = document.querySelector(".track-table thead tr");
  for (const cell of header.querySelectorAll("th[data-column]")) {
    cell.title = "Перетащи заголовок для порядка · линию справа для ширины · Shift + стрелка для перемещения";
    ensureTrackColumnResizeHandle(cell);
  }
}

function findNextResizableColumn(cell) {
  let nextCell = cell.nextElementSibling;
  while (nextCell && (!nextCell.dataset.column || hiddenTrackColumns.has(nextCell.dataset.column))) nextCell = nextCell.nextElementSibling;
  return nextCell;
}

function resizeDeltaBounds(column, currentWidth, nextColumn, nextWidth) {
  const [minimum, maximum] = TRACK_COLUMN_WIDTH_LIMITS[column];
  let lowerBound = minimum - currentWidth;
  let upperBound = maximum - currentWidth;
  if (nextColumn) {
    const [nextMinimum, nextMaximum] = TRACK_COLUMN_WIDTH_LIMITS[nextColumn];
    lowerBound = Math.max(lowerBound, nextWidth - nextMaximum);
    upperBound = Math.min(upperBound, nextWidth - nextMinimum);
  }
  return [lowerBound, upperBound];
}

// Saved widths describe preferences. Never write the current window's constraints back to storage.
function fitWidths(items, space) {
  const minimum = items.reduce((sum, item) => sum + item.min, 0);
  const preferred = items.reduce((sum, item) => sum + item.width, 0);
  const extra = items.reduce((sum, item) => sum + item.grow, 0);
  let edge = 0;
  return items.map((item, i) => {
    const start = Math.round(edge);
    if (space < minimum) edge += space * item.min / minimum;
    else if (space < preferred) edge += item.min + (space - minimum) * (item.width - item.min) / (preferred - minimum);
    else edge += item.width + (space - preferred) * (extra ? item.grow / extra : 1 / items.length);
    return (i === items.length - 1 ? space : Math.round(edge)) - start;
  });
}

function fitFileColumns(boxId, groupId, widths, fixed) {
  const box = byId(boxId);
  if (!box?.clientWidth) return;
  const group = byId(groupId);
  const table = group.closest("table");
  const columns = Array.from(group.querySelectorAll("col[data-col]"));
  const items = columns.map(col => {
    const id = col.dataset.col;
    const min = ({ name: 86, artist: 65, title: 68, size: 62, bpm: 44, key: 40, year: 44, energy: 54 })[id] || 60;
    return { min, width: Math.max(min, widths[id]), grow: id === "name" ? 3 : ["artist", "title", "comment"].includes(id) ? 1 : 0 };
  });
  table.style.width = "100%";
  table.classList.toggle("dense-columns", box.clientWidth < 1100);
  const leading = Array.from(group.children).slice(0, 2).map((col, i) => {
    const width = i === 0 ? 44 : 40;
    return { col, min: width, width, grow: 0 };
  });
  if (groupId === "folder-cols") {
    const all = [...leading, ...items.map((item, i) => ({ ...item, col: columns[i] }))];
    all.forEach((item, i) => { item.selector = "tr > :nth-child(" + (i + 1) + ")"; });
    layoutLibraryColumns(box, table, all);
  } else {
    const sizes = fitWidths(items, box.clientWidth - fixed);
    columns.forEach((col, i) => { col.style.width = sizes[i] + "px"; });
  }
}

const trackMinimum = { play: 32, waveform: 49, title: 89, localGenre: 73, genre: 98,
  bpm: 48, key: 36, energy: 49, bitrate: 60, scanned: 64, status: 62 };

function renderTrackColumnWidths(overrides = {}) {
  const space = elements.trackScroll.clientWidth;
  if (!space) return;
  const group = byId("track-column-group");
  const table = group.closest("table");
  const items = Array.from(group.children).filter(col => !hiddenTrackColumns.has(col.dataset.column)).map(col => {
    const id = col.dataset.column;
    if (!id) return { col, min: 34, width: 42, grow: 0, selector: col.dataset.fixedColumn === "selection" ? ".check-cell" : ".row-action-cell" };
    return { col, min: trackMinimum[id], width: Math.max(trackMinimum[id], overrides[id] ?? trackColumnWidth(id)),
      grow: ({ title: document.body.classList.contains("tracks-only") ? 12 : 4, localGenre: 2, genre: 3, waveform: 2, scanned: 1 })[id] || 0, selector: '[data-column="' + id + '"]' };
  });
  layoutLibraryColumns(elements.trackScroll, table, items);
}

function layoutLibraryColumns(box, table, items) {
  const space = box.clientWidth;
  const total = items.reduce((sum, item) => sum + item.min, 0);
  const split = space < total;
  table.classList.toggle("dense-columns", space < 1200);
  table.classList.toggle("split-columns", split);
  let lines = [items];
  if (split) {
    let index = 0, used = 0;
    while (index < items.length && used + items[index].min / 2 < total / 2) used += items[index++].min;
    lines = [items.slice(0, index), items.slice(index)];
  }
  let css = "";
  for (const line of lines) {
    const sizes = fitWidths(line, space);
    line.forEach(({col, selector}, i) => {
      col.style.width = sizes[i] + "px";
      if (split) css += "#" + box.id + " .split-columns " + selector + "{flex:0 0 " + sizes[i] + "px;}";
    });
  }
  let style = byId(box.id + "-line-widths");
  if (!style) {
    style = document.createElement("style");
    style.id = box.id + "-line-widths";
    document.head.append(style);
  }
  if (style.textContent !== css) style.textContent = css;
}

function trackColumnWidth(column) {
  return trackColumnWidths[column] ?? TRACK_COLUMN_WIDTH_DEFAULTS[column];
}

function persistTrackColumnWidths(widths) {
  trackColumnWidths = { ...trackColumnWidths, ...Object.fromEntries(Object.entries(widths).map(([column, width]) => [column, Math.round(width)])) };
  try {
    localStorage.setItem(TRACK_COLUMN_WIDTHS_KEY, JSON.stringify(trackColumnWidths));
    elements.columnReorderStatus.textContent = "Ширина колонок сохранена.";
  } catch {
    elements.columnReorderStatus.textContent = "Ширина применена только до закрытия вкладки.";
  }
}

function resizeTrackColumnBy(cell, requestedDelta) {
  const column = cell.dataset.column;
  const nextCell = findNextResizableColumn(cell);
  const currentWidth = trackColumnWidth(column);
  const nextWidth = nextCell ? trackColumnWidth(nextCell.dataset.column) : 0;
  const [minimumDelta, maximumDelta] = resizeDeltaBounds(column, currentWidth, nextCell?.dataset.column, nextWidth);
  const delta = Math.max(minimumDelta, Math.min(maximumDelta, requestedDelta));
  const widths = { [column]: currentWidth + delta };
  if (nextCell) widths[nextCell.dataset.column] = nextWidth - delta;
  renderTrackColumnWidths(widths);
  persistTrackColumnWidths(widths);
}

function workflowPanelWidthBounds() {
  const workspace = document.querySelector(".workspace");
  const styles = getComputedStyle(workspace);
  const shelfWidth = Number.parseFloat(styles.getPropertyValue("--shelf-width")) || 222;
  const handleWidth = 12;
  const minimumLibraryWidth = 440;
  const availableMaximum = workspace.clientWidth - shelfWidth - handleWidth - minimumLibraryWidth;
  return [260, Math.max(260, Math.min(460, availableMaximum))];
}

function setWorkflowPanelWidth(requestedWidth, persist = false) {
  const workspace = document.querySelector(".workspace");
  const handle = byId("workflow-resize");
  if (window.matchMedia("(max-width: 1010px)").matches) return;
  const [minimum, maximum] = workflowPanelWidthBounds();
  const width = Math.round(Math.max(minimum, Math.min(maximum, requestedWidth)));
  workspace.style.setProperty("--workflow-panel-width", width + "px");
  handle.setAttribute("aria-valuemin", String(minimum));
  handle.setAttribute("aria-valuemax", String(maximum));
  handle.setAttribute("aria-valuenow", String(width));
  if (persist) {
    try {
      localStorage.setItem(WORKFLOW_PANEL_WIDTH_KEY, String(width));
    } catch {
      return;
    }
  }
}

function wireWorkflowResize() {
  const workspace = document.querySelector(".workspace");
  const handle = byId("workflow-resize");
  const savedWidth = Number(localStorage.getItem(WORKFLOW_PANEL_WIDTH_KEY));
  const computedWidth = Number.parseFloat(getComputedStyle(workspace).getPropertyValue("--workflow-panel-width")) || 318;
  setWorkflowPanelWidth(Number.isFinite(savedWidth) && savedWidth > 0 ? savedWidth : computedWidth);
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || window.matchMedia("(max-width: 1010px)").matches) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = byId("workflow-panel").getBoundingClientRect().width;
    const pointerId = event.pointerId;
    handle.classList.add("is-resizing");
    document.body.classList.add("is-resizing-workflow");
    const onPointerMove = (moveEvent) => {
      if (moveEvent.pointerId === pointerId) setWorkflowPanelWidth(startWidth + startX - moveEvent.clientX);
    };
    const finishResize = (endEvent) => {
      if (endEvent && endEvent.pointerId !== pointerId) return;
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", finishResize, true);
      document.removeEventListener("pointercancel", finishResize, true);
      handle.classList.remove("is-resizing");
      document.body.classList.remove("is-resizing-workflow");
      setWorkflowPanelWidth(byId("workflow-panel").getBoundingClientRect().width, true);
    };
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", finishResize, true);
    document.addEventListener("pointercancel", finishResize, true);
  });
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const currentWidth = byId("workflow-panel").getBoundingClientRect().width;
    const delta = (event.key === "ArrowLeft" ? 1 : -1) * (event.shiftKey ? 32 : 12);
    setWorkflowPanelWidth(currentWidth + delta, true);
  });
  window.addEventListener("resize", () => {
    setWorkflowPanelWidth(Number(localStorage.getItem(WORKFLOW_PANEL_WIDTH_KEY)) || computedWidth);
  });
}

function wireColumnResizing() {
  const header = document.querySelector(".track-table thead");
  applyTrackColumnWidths();
  new ResizeObserver(() => renderTrackColumnWidths()).observe(elements.trackScroll);
  header.addEventListener("pointerdown", (event) => {
    const handle = event.target.closest(".column-resize-handle");
    if (!handle || event.button !== 0) return;
    const cell = handle.closest("th[data-column]");
    if (!cell) return;
    event.preventDefault();
    event.stopPropagation();
    const column = cell.dataset.column;
    const nextCell = findNextResizableColumn(cell);
    const startX = event.clientX;
    const startWidth = trackColumnWidth(column);
    const nextStartWidth = nextCell ? trackColumnWidth(nextCell.dataset.column) : 0;
    const [minimumDelta, maximumDelta] = resizeDeltaBounds(column, startWidth, nextCell?.dataset.column, nextStartWidth);
    let latestWidths = {};
    const pointerId = event.pointerId;
    handle.classList.add("is-resizing");
    cell.classList.add("is-resizing");
    document.body.classList.add("is-resizing-track-column");
    const onPointerMove = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const delta = Math.max(minimumDelta, Math.min(maximumDelta, moveEvent.clientX - startX));
      latestWidths = { [column]: startWidth + delta };
      if (nextCell) latestWidths[nextCell.dataset.column] = nextStartWidth - delta;
      renderTrackColumnWidths(latestWidths);
    };
    const finishResize = (endEvent) => {
      if (endEvent && endEvent.pointerId !== pointerId) return;
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", finishResize, true);
      document.removeEventListener("pointercancel", finishResize, true);
      handle.classList.remove("is-resizing");
      cell.classList.remove("is-resizing");
      document.body.classList.remove("is-resizing-track-column");
      if (Object.keys(latestWidths).length) {
        persistTrackColumnWidths(latestWidths);
        renderTrackColumnWidths(trackColumnWidths);
      }
    };
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", finishResize, true);
    document.addEventListener("pointercancel", finishResize, true);
  });
  header.addEventListener("keydown", (event) => {
    if (!event.target.closest(".column-resize-handle") || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const cell = event.target.closest("th[data-column]");
    if (!cell) return;
    event.preventDefault();
    event.stopPropagation();
    resizeTrackColumnBy(cell, (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 24 : 10));
  });
}

// Right-click on the column titles: tick the columns that should be shown. The choice is saved and survives closing the program.
let hiddenTrackColumns = readHiddenTrackColumns();

function applyColumnVisibility() {
  let style = byId("track-column-visibility");
  if (!style) {
    style = document.createElement("style");
    style.id = "track-column-visibility";
    document.head.append(style);
  }
  style.textContent = [...hiddenTrackColumns].map((column) => '#track-table-scroll [data-column="' + column + '"] { display: none; }').join(" ");
  renderTrackColumnWidths();
}

function saveHiddenColumns() {
  try {
    localStorage.setItem(TRACK_COLUMN_HIDDEN_KEY, JSON.stringify([...hiddenTrackColumns]));
  } catch {
    toast("Выбор колонок применён только до закрытия программы: браузер не дал его сохранить.", "warning");
  }
}

function wireColumnVisibility() {
  applyColumnVisibility();
  const menu = document.createElement("div");
  menu.className = "track-context-menu column-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Колонки таблицы");
  menu.hidden = true;
  document.body.append(menu);
  const close = () => { menu.hidden = true; };
  const render = () => {
    const shown = TRACK_COLUMN_IDS.length - hiddenTrackColumns.size;
    menu.replaceChildren(...trackColumnOrder.map((column) => {
      const checked = !hiddenTrackColumns.has(column);
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitemcheckbox");
      item.setAttribute("aria-checked", String(checked));
      item.dataset.toggleColumn = column;
      item.disabled = checked && shown <= 1; // the last visible column stays
      const mark = document.createElement("span");
      mark.className = "column-check";
      mark.textContent = checked ? "✓" : "";
      const label = document.createElement("span");
      label.textContent = TRACK_COLUMN_LABELS[column] ?? column;
      item.append(mark, label);
      return item;
    }), Object.assign(document.createElement("div"), { className: "track-menu-separator", role: "separator" }), (() => {
      const all = document.createElement("button");
      all.type = "button";
      all.setAttribute("role", "menuitem");
      all.dataset.showAllColumns = "1";
      all.textContent = "Показать все колонки";
      all.disabled = !hiddenTrackColumns.size;
      return all;
    })());
  };
  document.querySelector(".track-table thead").addEventListener("contextmenu", (event) => {
    event.preventDefault();
    render();
    menu.hidden = false;
    menu.style.left = Math.max(6, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top = Math.max(6, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 6)) + "px";
    menu.querySelector("button:not(:disabled)")?.focus();
  });
  menu.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-toggle-column]");
    if (toggle && !toggle.disabled) {
      const column = toggle.dataset.toggleColumn;
      if (hiddenTrackColumns.has(column)) hiddenTrackColumns.delete(column);
      else if (hiddenTrackColumns.size < TRACK_COLUMN_IDS.length - 1) hiddenTrackColumns.add(column);
    } else if (event.target.closest("[data-show-all-columns]")) {
      hiddenTrackColumns.clear();
    } else {
      return;
    }
    applyColumnVisibility();
    saveHiddenColumns();
    render();
    measuredRowHeights.clear();
    measuredRowTotal = 0;
    renderRows();
    menu.querySelector("[data-toggle-column]:not(:disabled)")?.focus?.({ preventScroll: true });
  });
  document.addEventListener("click", (event) => { if (!menu.hidden && !menu.contains(event.target)) close(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
  window.addEventListener("scroll", (event) => { if (!menu.contains(event.target)) close(); }, true);
  window.addEventListener("resize", close);
}

function moveTrackColumn(column, direction) {
  const index = trackColumnOrder.indexOf(column);
  const target = Math.max(0, Math.min(trackColumnOrder.length - 1, index + direction));
  if (index < 0 || target === index) return;
  trackColumnOrder.splice(index, 1);
  trackColumnOrder.splice(target, 0, column);
  applyTrackColumnOrder();
  try {
    localStorage.setItem(TRACK_COLUMN_ORDER_KEY, JSON.stringify(trackColumnOrder));
  } catch {
    elements.columnReorderStatus.textContent = "Порядок колонок применён только до закрытия вкладки.";
    return;
  }
  const label = document.querySelector('.track-table th[data-column="' + column + '"]')?.textContent.trim() || column;
  elements.columnReorderStatus.textContent = "Колонка «" + label + "» перемещена.";
}

// Only the rows near the viewport live in the DOM; spacer rows stand in for the rest.
// Rows differ in height (one or two genre lines, progress strip), so every rendered row is measured and remembered;
// rows never seen yet count as the average. Positions come from those heights, not from one fixed row pitch.
const ROW_WINDOW_BUFFER = 12;
const ROW_EDGE_MARGIN = 420;
let windowTracks = [];
let rowWindow = { start: 0, end: 0 };
const measuredRowHeights = new Map();
let measuredRowTotal = 0;

const averageRowHeight = () => (measuredRowHeights.size ? measuredRowTotal / measuredRowHeights.size : 66);

function rowSpacer(height) {
  return height > 0
    ? '<tr class="row-spacer" aria-hidden="true"><td colspan="13" style="height:' + Math.round(height) + 'px"></td></tr>'
    : "";
}

function rowOffsets(visible) {
  const average = averageRowHeight();
  const offsets = new Float64Array(visible.length + 1);
  for (let index = 0; index < visible.length; index += 1) offsets[index + 1] = offsets[index] + (measuredRowHeights.get(visible[index].id) ?? average);
  return offsets;
}

// first index whose bottom edge is below `position`
function rowIndexAt(offsets, position) {
  let low = 0;
  let high = offsets.length - 2;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (offsets[middle + 1] <= position) low = middle + 1;
    else high = middle;
  }
  return low;
}

// True when the rendered rows reach past both edges of the visible part of the scroller (unless the list itself ends there).
function rowsCoverViewport() {
  const scroller = elements.trackScroll;
  const rows = elements.trackRows.querySelectorAll(".track-row");
  if (!scroller || !rows.length) return true;
  const view = scroller.getBoundingClientRect();
  const reachesTop = rowWindow.start === 0 || rows[0].getBoundingClientRect().top < view.top - ROW_EDGE_MARGIN / 2;
  const reachesBottom = rowWindow.end >= windowTracks.length || rows[rows.length - 1].getBoundingClientRect().bottom > view.bottom + ROW_EDGE_MARGIN / 2;
  return reachesTop && reachesBottom;
}

function paintRowWindow(visible, attempt = 0) {
  windowTracks = visible;
  const scroller = elements.trackScroll;
  const top = scroller?.scrollTop || 0;
  const viewport = scroller?.clientHeight || 600;
  const offsets = rowOffsets(visible);
  const first = visible.length ? rowIndexAt(offsets, top) : 0;
  const last = visible.length ? rowIndexAt(offsets, top + viewport) : 0;
  const start = Math.max(0, first - ROW_WINDOW_BUFFER);
  const end = Math.min(visible.length, last + 1 + ROW_WINDOW_BUFFER);
  rowWindow = { start, end: Math.max(start, end) };
  elements.trackRows.innerHTML = rowSpacer(offsets[rowWindow.start])
    + visible.slice(rowWindow.start, rowWindow.end).map(renderTrackRow).join("")
    + rowSpacer(offsets[visible.length] - offsets[rowWindow.end]);
  const rows = Array.from(elements.trackRows.querySelectorAll(".track-row"));
  trackRowElements = new Map(rows.map((row) => [row.dataset.track, row]));
  trackProgressElements = new Map(Array.from(elements.trackRows.querySelectorAll(".track-progress-row"), (row) => [row.dataset.trackProgressFor, row]));
  applyTrackColumnOrder();
  // remember the real heights (row + its progress strip), then size the bottom spacer from what is known now
  for (const row of rows) {
    const height = row.getBoundingClientRect().height + (row.nextElementSibling?.classList.contains("track-progress-row") ? row.nextElementSibling.getBoundingClientRect().height : 0);
    if (height < 20) continue;
    measuredRowTotal += height - (measuredRowHeights.get(row.dataset.track) ?? 0);
    measuredRowHeights.set(row.dataset.track, height);
  }
  const bottomSpacer = elements.trackRows.querySelector(".row-spacer:last-child td");
  if (bottomSpacer && rowWindow.end < visible.length) {
    const known = rowOffsets(visible);
    bottomSpacer.style.height = Math.round(known[visible.length] - known[rowWindow.end]) + "px";
  }
  // the estimates changed or the rows missed the viewport: paint again from the corrected heights
  if (attempt < 3 && visible.length > rows.length && !rowsCoverViewport()) {
    paintRowWindow(visible, attempt + 1);
    return;
  }
  drawRowWaveforms();
  const waveformCanvases = elements.trackRows.querySelectorAll("canvas[data-waveform-track]");
  if (waveformObserver) waveformCanvases.forEach((canvas) => waveformObserver.observe(canvas));
  else visible.slice(rowWindow.start, rowWindow.start + 3).forEach((track) => { if (!track.waveformError) void ensureTrackWaveform(track); });
  syncInlineGenreEditor();
}

function onTrackScroll() {
  if (!elements.trackScroll || windowTracks.length <= rowWindow.end - rowWindow.start) return;
  if (!rowsCoverViewport()) paintRowWindow(windowTracks);
}

function renderRows() {
  const visible = visibleTracks();
  const listedTracks = tracks.filter(listedInView);
  const hasTracks = activeFilter === "hidden" && !baseViewOpen() ? tracks.some((track) => track.hiddenInList) : listedTracks.length > 0;
  if (baseViewOpen() && !byId("tags-dialog").open) pullBaseSelection();
  elements.tableShell.classList.toggle("has-no-tracks", !hasTracks);
  elements.noResults.classList.toggle("is-visible", hasTracks && visible.length === 0);
  paintRowWindow(visible);
  const totalForFilter = activeFilter === "hidden" && !baseViewOpen() ? tracks.length - listedTracks.length : listedTracks.length;
  elements.visibleCount.textContent = hasTracks ? visible.length + " / " + totalForFilter + (visible.length === 1 ? " трек" : " треков") : "0 треков";
  elements.selectionCount.textContent = t(selectedForSet.size ? selectedForSet.size + " отмечено" : "ничего не отмечено");
  // the header checkbox: ticked when every listed track is marked, half-ticked when only some are
  const checkAll = byId("check-all-tracks");
  if (checkAll) {
    const markedHere = visible.filter((track) => selectedForSet.has(track.id)).length;
    checkAll.checked = visible.length > 0 && markedHere === visible.length;
    checkAll.indeterminate = markedHere > 0 && markedHere < visible.length;
    checkAll.disabled = visible.length === 0;
  }
  if (!analysisInProgress) renderWorkflow();
  const selectedGenresCount = tracks.filter((track) => selectedForSet.has(track.id) && String(track.genre ?? "").trim()).length;
  const selectedLocalGenresCount = tracks.filter((track) => selectedForSet.has(track.id)
    && String(track.localGenre ?? "").trim()
    && !track.genreVerified
    && !["manual", "accepted"].includes(track.genreOrigin)).length;
  elements.makeSetSelection.disabled = selectedForSet.size === 0;
  elements.editSelectedGenres.disabled = selectedForSet.size === 0 || analysisInProgress;
  elements.editSelectedGenres.textContent = selectedForSet.size ? "Разметить жанр · " + selectedForSet.size : "Разметить жанр";
  elements.useSelectedLocalGenres.disabled = selectedLocalGenresCount === 0 || analysisInProgress;
  elements.useSelectedLocalGenres.textContent = selectedLocalGenresCount ? "В итоговые жанры · " + selectedLocalGenresCount : "В итоговые жанры";
  elements.confirmSelectedGenres.disabled = selectedGenresCount === 0 || analysisInProgress;
  elements.confirmSelectedGenres.textContent = selectedGenresCount ? "Подтвердить жанры · " + selectedGenresCount : "Подтвердить жанры";
  elements.deleteSelectedTracks.disabled = selectedForSet.size === 0 || analysisInProgress;
  elements.deleteSelectedTracks.textContent = selectedForSet.size ? "Удалить отмеченные · " + selectedForSet.size : "Удалить отмеченные";
  const ownTracks = tracks.filter((track) => !track.djVirtual); // files only shown from the DJ base are not in the program's library
  elements.clearTrackDatabase.disabled = ownTracks.length === 0 || analysisInProgress;
  const fileSize = ownTracks.reduce((total, track) => total + (track.fileSize || 0), 0);
  elements.librarySubtitle.textContent = ownTracks.length
    ? ownTracks.length + " файлов · " + formatBytes(fileSize) + " в локальной библиотеке"
    : "Коллекция пуста — добавь музыку для подготовки к сету.";
  renderWorkflow();
}

function renderSegments(result) {
  const details = byId("genre-profile");
  const profile = describeProfile(result?.acousticProfile);
  details.hidden = !profile;
  byId("genre-profile-values").textContent = profile;
  if (!result?.segments?.length) {
    elements.segmentList.innerHTML = ["Открытие", "Середина", "Финал"].map((label) => '<div class="segment-empty">' + label + "<span>—</span></div>").join("");
    return;
  }
  elements.segmentList.innerHTML = result.segments.map((segment) => {
    const winner = segment.top[0];
    return '<div class="segment-row"><span>' + escapeHtml(segment.label) + "</span><strong>"
      + escapeHtml(winner?.genre || "не определён") + "</strong><small>" + (segment.top.length > 1 ? "+ " + (segment.top.length - 1) : "") + "</small></div>";
  }).join("");
}

function genresWithParent(name) {
  const normalized = String(name ?? "").trim().toLowerCase();
  return GENRE_TAXONOMY.filter((genre) => genre.parent?.trim().toLowerCase() === normalized);
}

function genreBranchContains(genre, selectedName) {
  if (genre.name.toLowerCase() === String(selectedName ?? "").toLowerCase()) return true;
  return genresWithParent(genre.name).some((child) => genreBranchContains(child, selectedName));
}

function renderGenreTreeNode(genre, field, currentName, prefix = "", level = 1, family = genre.family ?? "Other") {
  const children = genresWithParent(genre.name);
  const index = GENRE_TAXONOMY.indexOf(genre);
  const childId = "genre-" + (prefix ? prefix + "-" : "") + field + "-node-" + index;
  const isSelected = genre.name.toLowerCase() === String(currentName ?? "").toLowerCase();
  const childContainsSelection = children.some((child) => genreBranchContains(child, currentName));
  const expandButton = children.length
    ? '<button class="genre-tree-expand" type="button" data-genre-expand="' + childId + '" aria-label="Показать поджанры ' + escapeHtml(genre.name)
      + '" aria-controls="' + childId + '" aria-expanded="' + childContainsSelection + '"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7 5 5 5-5"/></svg></button>'
    : '<span class="genre-tree-spacer" aria-hidden="true"></span>';
  return '<div class="genre-tree-node" data-family="' + familySlug(family) + '" data-level="' + level + '"><div class="genre-tree-row"><button class="genre-tree-choice" type="button" style="--genre-color:' + genreColor(genre.name) + '" data-genre-choice="' + field
    + '" data-genre-value="' + escapeHtml(genre.name) + '" aria-pressed="' + isSelected + '">' + escapeHtml(genre.name) + '</button>' + expandButton
    + '</div>' + (children.length ? '<div class="genre-tree-children" id="' + childId + '"' + (childContainsSelection ? "" : " hidden") + '>'
      + children.map((child) => renderGenreTreeNode(child, field, currentName, prefix, level + 1, family)).join("") + "</div>" : "") + "</div>";
}

function renderGenreFamily(family, entries, field, currentName, prefix = "") {
  const familyRoot = entries.find((genre) => !genre.parent && genre.name.toLowerCase() === family.toLowerCase());
  const roots = entries.filter((genre) => !genre.parent || !GENRE_BY_NAME.has(genre.parent.trim().toLowerCase()));
  const familyChildren = familyRoot ? genresWithParent(familyRoot.name) : [];
  const otherRoots = roots.filter((genre) => genre !== familyRoot);
  const isExpanded = (familyRoot && genreBranchContains(familyRoot, currentName))
    || otherRoots.some((genre) => genreBranchContains(genre, currentName));
  const content = familyChildren.map((genre) => renderGenreTreeNode(genre, field, currentName, prefix, 1, family)).join("")
    + otherRoots.map((genre) => renderGenreTreeNode(genre, field, currentName, prefix, 1, family)).join("");
  const familyId = "genre-" + (prefix ? prefix + "-" : "") + field + "-family-" + familySlug(family);
  return '<section class="genre-tree-family" data-family="' + familySlug(family) + '" aria-label="' + escapeHtml(family) + '"><div class="genre-tree-row">'
    + (familyRoot
      ? '<button class="genre-tree-choice genre-tree-family-choice" type="button" data-genre-choice="' + field + '" data-genre-value="' + escapeHtml(familyRoot.name)
        + '" aria-pressed="' + (familyRoot.name.toLowerCase() === String(currentName ?? "").toLowerCase()) + '">' + escapeHtml(family) + '</button>'
      : '<span class="genre-tree-family-label">' + escapeHtml(family) + "</span>")
    + '<button class="genre-tree-expand" type="button" data-genre-expand="' + familyId + '" aria-label="Показать жанры ' + escapeHtml(family)
    + '" aria-controls="' + familyId + '" aria-expanded="' + Boolean(isExpanded) + '"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7 5 5 5-5"/></svg></button>'
    + '</div><div class="genre-tree-children genre-tree-family-children" id="' + familyId + '"' + (isExpanded ? "" : " hidden") + '>' + content + "</div></section>";
}

function highlightGenreSearchMatch(name, query) {
  const value = String(name ?? "");
  const term = String(query ?? "").trim();
  const index = value.toLocaleLowerCase().indexOf(term.toLocaleLowerCase());
  if (index < 0 || !term) return '<mark class="genre-search-highlight">' + escapeHtml(value) + "</mark>";
  return escapeHtml(value.slice(0, index))
    + '<mark class="genre-search-highlight">' + escapeHtml(value.slice(index, index + term.length)) + "</mark>"
    + escapeHtml(value.slice(index + term.length));
}

function renderGenreSearchResults(picker, query) {
  const tree = picker.querySelector("[data-genre-tree]");
  const results = picker.querySelector("[data-genre-search-results]");
  const normalizedQuery = String(query ?? "").trim();
  if (!tree || !results) return;
  tree.hidden = Boolean(normalizedQuery);
  results.hidden = !normalizedQuery;
  if (!normalizedQuery) return;
  const field = picker.dataset.genrePicker;
  const select = picker.querySelector("[data-genre-select]");
  const currentName = select?.value || "";
  const matches = searchGenres(normalizedQuery);
  const custom = normalizedQuery.length <= 64 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &+./()'’_-]*$/u.test(normalizedQuery)
    && !GENRE_BY_NAME.has(canonicalGenreName(normalizedQuery).toLowerCase())
    ? '<button type="button" class="genre-tree-choice genre-search-result" data-genre-choice="' + field
      + '" data-genre-value="' + escapeHtml(normalizedQuery) + '">+ ' + escapeHtml(normalizedQuery) + '</button>' : "";
  results.innerHTML = '<p class="genre-search-result-count" role="status" aria-live="polite">Найдено жанров: ' + matches.length + '</p>' + custom
    + matches.map((genre) => {
      const path = getGenreSearchPath(genre);
      return '<button class="genre-tree-choice genre-search-result" type="button" data-genre-choice="' + field
        + '" data-genre-value="' + escapeHtml(genre.name) + '" aria-pressed="'
        + (genre.name.toLowerCase() === currentName.toLowerCase()) + '"><strong class="genre-search-result-name">'
        + highlightGenreSearchMatch(genre.name, normalizedQuery) + '</strong>'
        + (path ? '<small class="genre-search-result-path">' + escapeHtml(path) + "</small>" : "") + "</button>";
    }).join("");
}

function renderGenrePicker(field, currentName, noneLabel, root = byId("track-dialog"), prefix = "", enabled = true) {
  const picker = root.querySelector('[data-genre-picker="' + field + '"]');
  if (!picker) return;
  const menu = picker.querySelector(".genre-picker-menu");
  const label = picker.querySelector("[data-genre-picker-label]");
  const trigger = picker.querySelector(".genre-picker-trigger");
  const select = picker.querySelector("[data-genre-select]");
  const searchQuery = menu.querySelector("[data-genre-search]")?.value || "";
  const normalizedName = String(currentName ?? "").trim().toLowerCase();
  const canonicalName = GENRE_BY_NAME.get(normalizedName)?.name || currentName || "";
  const customOption = currentName && !GENRE_BY_NAME.has(currentName.toLowerCase())
    ? '<button class="genre-tree-choice" type="button" data-genre-choice="' + field + '" data-genre-value="' + escapeHtml(currentName)
      + '" aria-pressed="true">' + escapeHtml(currentName) + ' <span>сохранённая метка</span></button>'
    : "";
  const clearOption = '<button class="genre-tree-choice genre-tree-clear" type="button" data-genre-choice="' + field + '" data-genre-value="" aria-pressed="'
    + !currentName + '">' + escapeHtml(noneLabel) + '</button>';
  menu.innerHTML = '<label class="genre-picker-search"><span>ПОИСК ЖАНРА</span><input type="search" data-genre-search aria-label="Поиск жанра" placeholder="Начни вводить название" autocomplete="off" value="'
    + escapeHtml(searchQuery) + '"></label>' + clearOption + customOption
    + '<div class="genre-picker-tree" data-genre-tree>'
    + '<div class="genre-quick-choices">' + ["Disco", "Funk-Pop", "Soul", "R&B", "Funk", "Pop",
      "House", "Deep house", "Minimal", "Deep Tech", "Minimal deep tech", "Minimal Tech House"].map(name =>
      '<button type="button" class="genre-tree-choice" data-genre-choice="' + field + '" data-genre-value="' + escapeHtml(name)
      + '" aria-pressed="' + (name.toLowerCase() === normalizedName) + '">' + escapeHtml(name === "Minimal deep tech" ? "Minimal / Deep Tech" : canonicalGenreName(name)) + '</button>').join("") + '</div>'
    + Array.from(genresByFamily, ([family, entries]) => renderGenreFamily(family, entries, field, currentName, prefix)).join("")
    + '</div><div class="genre-search-results" data-genre-search-results hidden></div>';
  renderGenreSearchResults(picker, searchQuery);
  if (select) {
    const options = Array.from(genresByFamily, ([family, entries]) => '<optgroup label="' + escapeHtml(family) + '">'
      + entries.map((genre) => '<option value="' + escapeHtml(genre.name) + '">' + escapeHtml(genre.name) + "</option>").join("") + "</optgroup>").join("");
    const selectedCustomOption = currentName && !GENRE_BY_NAME.has(normalizedName)
      ? '<option value="' + escapeHtml(currentName) + '">' + escapeHtml(currentName) + " · сохранённая метка</option>" : "";
    select.innerHTML = '<option value="">' + escapeHtml(noneLabel) + "</option>" + selectedCustomOption + options;
    select.value = canonicalName;
    select.disabled = !enabled;
  }
  if (label) label.textContent = currentName || noneLabel;
  trigger.disabled = !enabled;
  trigger.setAttribute("aria-expanded", String(!menu.hidden));
}

function renderGenreOptions(track) {
  const currentGenre = track?.genre ?? "";
  const currentSecondary = track?.genreSecondary ?? "";
  const root = byId("track-dialog");
  renderGenrePicker("primary", currentGenre, "Не размечен", root, "", Boolean(track));
  renderGenrePicker("secondary", currentSecondary, "Без второго жанра", root, "", Boolean(track && currentGenre));
}

function positionInlineGenreEditor() {
  if (!inlineGenreEditor) return;
  const { element, anchor } = inlineGenreEditor;
  if (!element.isConnected || !anchor?.isConnected) {
    closeInlineGenreEditor();
    return;
  }
  const bounds = anchor.getBoundingClientRect();
  const panelBounds = element.getBoundingClientRect();
  const width = Math.min(panelBounds.width, Math.max(0, window.innerWidth - 24));
  if (panelBounds.width > width) element.style.width = width + "px";
  const height = panelBounds.height;
  const left = Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12));
  const below = bounds.bottom + 8;
  const top = below + height <= window.innerHeight - 12
    ? below
    : Math.max(12, Math.min(bounds.top - height - 8, window.innerHeight - height - 12));
  element.style.left = left + "px";
  element.style.top = top + "px";
}

function syncInlineGenreEditor() {
  if (!inlineGenreEditor) return;
  const row = Array.from(elements.trackRows.querySelectorAll("tr[data-track]"))
    .find((item) => item.dataset.track === inlineGenreEditor.trackId);
  const anchor = row?.querySelector("[data-edit-genre]");
  if (!anchor) {
    closeInlineGenreEditor();
    return;
  }
  inlineGenreEditor.anchor = anchor;
  positionInlineGenreEditor();
}

function closeInlineGenreEditor(restoreFocus = false) {
  if (!inlineGenreEditor) return;
  const anchor = inlineGenreEditor.anchor;
  inlineGenreEditor.element.remove();
  inlineGenreEditor = null;
  if (restoreFocus && anchor?.isConnected) anchor.focus();
}

const SOURCE_LABELS = { beatport: "Beatport", apple: "Apple Music", discogs: "Discogs", gemini: "AI-поиск", traxsource: "Traxsource", bandcamp: "Bandcamp", lastfm: "Last.fm", audiodb: "TheAudioDB", profile: "Профиль артиста", soundcloud: "SoundCloud", web: "Интернет", acoustid: "AcoustID", local: "Модель", spotify: "Spotify" };

// Up to four ready (genre, subgenre) answers from the last internet check, one key (1-4) or one click each.
function renderSourceConfirm(track) {
  const found = track?.hybridResult?.final_genre;
  if (!found) return "";
  const sources = (track.hybridResult.sources_used || []).map((source) => SOURCE_LABELS[source] || source).join(" + ") || "Интернет";
  const done = track.sourceConfirmed === found;
  return '<div class="genre-source-confirm"><span><small>Найдено в источнике · ' + escapeHtml(sources) + "</small><strong>" + escapeHtml(found)
    + "</strong></span><button class=\"button button-outline\" type=\"button\" data-confirm-source" + (done ? " disabled" : "") + ">"
    + (done ? "Источник подтверждён" : "Подтвердить источник") + "</button></div>";
}

// "the source found it right": its genre becomes the user's truth (with the sources' votes, so trust credits them)
async function confirmSourceGenre(track) {
  const found = track?.hybridResult?.final_genre;
  if (!found) return;
  holdTrackOrder();
  if (track.genre !== found) {
    track.genre = found;
    track.genreSecondary = track.hybridResult.final_secondary_genre && track.hybridResult.final_secondary_genre !== found ? track.hybridResult.final_secondary_genre : "";
  }
  Object.assign(track, { genreOrigin: "accepted", genreVerified: true, genreMemoryConfirmed: true, sourceConfirmed: found, analysisStatus: "ready" });
  track.analysisTasks ??= {};
  track.analysisTasks.genre = "done";
  await saveTrack(track);
  const saved = await saveManualGenreFeedback(track);
  toast(saved ? "Ответ источника записан в память как правильный." : "Жанр подтверждён; в память он попадёт после локального анализа аудио.", saved ? undefined : "warning");
  render();
}

function renderGenreCandidates(track) {
  const evidence = track?.hybridResult?.genre_evidence;
  const pairs = Array.isArray(evidence?.pairs) ? evidence.pairs.slice(0, 4) : [];
  if (!pairs.length) return "";
  const identified = evidence.identified?.identified_title
    ? '<small class="genre-candidates-note">AcoustID узнал трек: ' + escapeHtml([evidence.identified.identified_artist, evidence.identified.identified_title].filter(Boolean).join(" — ")) + "</small>"
    : "";
  return '<div class="genre-candidates" role="group" aria-label="Варианты из источников"><span class="genre-candidates-title">ВАРИАНТЫ · клавиши 1–' + pairs.length + "</span>"
    + pairs.map((pair, index) => '<button class="genre-candidate" type="button" data-genre-pair="' + index + '" data-primary="' + escapeHtml(pair.primary)
      + '" data-secondary="' + escapeHtml(pair.secondary || "") + '"><kbd>' + (index + 1) + "</kbd><strong>" + escapeHtml(pair.primary) + (pair.secondary ? " · " + escapeHtml(pair.secondary) : "")
      + "</strong><small>" + escapeHtml((pair.sources || []).map((source) => SOURCE_LABELS[source] || source).join(" + ")) + "</small></button>").join("")
    + identified + "</div>";
}

function applyGenrePair(editor, primary, secondary) {
  renderGenrePicker("primary", primary, "Не размечен", editor, "inline", true);
  renderGenrePicker("secondary", secondary && secondary !== primary ? secondary : "", "Без второго жанра", editor, "inline", true);
  updateInlineGenreLearningAction();
  editor.querySelector("[data-inline-genre-save]")?.focus(); // Enter now saves
}

function openInlineGenreEditor(trackId, anchor) {
  if (inlineGenreEditor?.trackId === trackId) {
    closeInlineGenreEditor();
    return;
  }
  closeInlineGenreEditor();
  const track = tracks.find((item) => item.id === trackId);
  if (!track) return;
  const element = document.createElement("section");
  element.className = "inline-genre-editor";
  element.setAttribute("role", "dialog");
  element.setAttribute("aria-label", "Изменить жанры трека");
  element.innerHTML = '<div class="inline-genre-editor-header"><div><span class="panel-title">ЖАНР ТРЕКА</span><strong>'
    + escapeHtml(track.title || track.fileName) + '</strong></div><button class="button-icon small-icon" type="button" data-inline-genre-close aria-label="Закрыть редактор жанров">'
    + '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button></div>'
    + '<label class="genre-editor"><span>Основной жанр</span><div class="genre-picker" data-genre-picker="primary">'
    + '<button class="genre-picker-trigger" id="genre-inline-primary-trigger" type="button" aria-haspopup="tree" aria-expanded="false" aria-controls="genre-inline-primary-menu">'
    + '<span data-genre-picker-label></span><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7 5 5 5-5"/></svg></button>'
    + '<div class="genre-picker-menu" id="genre-inline-primary-menu" role="group" aria-label="Основной жанр" hidden></div>'
    + '<select data-genre-select="primary" hidden></select></div></label>'
    + '<label class="genre-editor"><span>Поджанр</span><div class="genre-picker" data-genre-picker="secondary">'
    + '<button class="genre-picker-trigger" id="genre-inline-secondary-trigger" type="button" aria-haspopup="tree" aria-expanded="false" aria-controls="genre-inline-secondary-menu">'
    + '<span data-genre-picker-label></span><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7 5 5 5-5"/></svg></button>'
    + '<div class="genre-picker-menu" id="genre-inline-secondary-menu" role="group" aria-label="Поджанр" hidden></div>'
    + '<select data-genre-select="secondary" hidden></select></div></label>'
    + renderGenreCandidates(track)
    + renderSourceConfirm(track)
    + '<label class="acapella-toggle"><input type="checkbox" data-inline-acapella' + (track.isAcapella ? " checked" : "") + '><span><strong>Акапелла</strong>'
    + '<small>только вокал без музыки: это тип трека, а не жанр. В обучение жанров не попадает</small></span></label>'
    + '<p class="genre-learning-explanation" data-inline-genre-learning-note>При выключенном автосохранении нажми «Подтвердить жанры», чтобы добавить метку в память.</p>'
    + '<div class="inline-genre-editor-actions"><button class="button button-outline" type="button" data-inline-genre-cancel>Отмена</button>'
    + '<button class="button button-outline" type="button" data-inline-genre-clear>Сбросить жанр</button>'
    + '<button class="button button-primary" type="button" data-inline-genre-save>Сохранить жанры</button>'
    + '<button class="button button-outline" type="button" data-inline-genre-save-learning disabled>Повторить сохранение</button></div>';
  document.body.append(element);
  inlineGenreEditor = { trackId, anchor, element };
  renderGenrePicker("primary", track.genre, "Не размечен", element, "inline", true);
  renderGenrePicker("secondary", track.genreSecondary, "Без второго жанра", element, "inline", Boolean(track.genre));
  renderGenreLearningAction(track);
  positionInlineGenreEditor();
  element.querySelector("#genre-inline-primary-trigger").focus();
}

function renderAlternatives(result) {
  const choices = result?.top ?? [];
  const modelChoices = choices.map((item, index) => '<button class="alternative-chip" data-alternative="'
    + escapeHtml(item.genre) + '" type="button" title="Выбрать ' + escapeHtml(item.genre) + '">' + (index === 0 ? "основной · " : "")
    + escapeHtml(item.genre) + "</button>").join("");
  const learned = result?.learningMatch;
  const learnedChoice = learned && ["automatic", "suggestion", "learned"].includes(learned.type)
    ? '<button class="alternative-chip learned-alternative" data-alternative="' + escapeHtml(learned.primary)
      + '" data-alternative-secondary="' + escapeHtml(learned.secondary || "") + '" type="button" title="Подтверждено личной памятью">'
      + (learned.type === "automatic" ? "АВТО · " : learned.type === "learned" ? "ПАМЯТЬ · " : "ПОХОЖИЕ · ")
      + escapeHtml([learned.primary, learned.secondary].filter(Boolean).join(" / ")) + "</button>"
    : "";
  elements.genreAlternatives.innerHTML = modelChoices + learnedChoice;
}

function transitionMatches(track) {
  if (!Number.isFinite(track?.bpm)) return [];
  return tracks
    .filter((candidate) => candidate.id !== track.id && Number.isFinite(candidate.bpm))
    .map((candidate) => ({ track: candidate, score: scoreTransition(track, candidate) }))
    .filter((match) => match.score.tempoDelta <= 7)
    .sort((first, second) => first.score.rankScore - second.score.rankScore)
    .slice(0, 3);
}

function renderTransitions(track) {
  if (!track || !Number.isFinite(track.bpm)) {
    elements.transitionList.innerHTML = "<p>После определения темпа появятся варианты, совместимые по BPM и тональности.</p>";
    return;
  }
  const matches = transitionMatches(track);
  elements.transitionList.innerHTML = matches.length
    ? matches.map(({ track: candidate, score }) => '<button class="transition-pick" data-transition="' + escapeHtml(candidate.id) + '" type="button">'
      + "<strong>" + escapeHtml(candidate.title || candidate.fileName) + "</strong><em>" + Math.round(candidate.bpm) + " BPM</em>"
      + "<span>" + escapeHtml(candidate.artist || candidate.genre || "Артист не указан") + "</span><span class=\"transition-note\">"
      + (score.keyCompatible === true ? "тонально совместим" : score.keyCompatible === false ? "проверь тональность" : "тональность неизвестна")
      + "</span></button>").join("")
    : "<p>Пока нет треков в пределах ±7 BPM или половинного темпа.</p>";
}

function drawFrequencyBars(context, width, height, bars, ratio = 0) {
  drawBands(context, width, height, bars, ratio);
}

// Peaks come first (fast); the frequency data that colours the wave is added when the track is selected or played.
const peaksAsBands = new WeakMap();
function bandsOf(track) {
  if (track?.waveformBands?.length) return track.waveformBands;
  if (!track?.waveform?.length) return null;
  let bands = peaksAsBands.get(track.waveform);
  if (!bands) { bands = bandsFromPeaks(track.waveform); peaksAsBands.set(track.waveform, bands); }
  return bands;
}

const bandJobs = new Set();
async function ensureTrackBands(track) {
  if (!track || track.waveformBands?.length || bandJobs.has(track.id) || !hasTrackMedia(track.id) || track.analysisStatus === "analyzing") return;
  bandJobs.add(track.id);
  try {
    const file = await loadTrackMedia(track.id);
    if (!file) return;
    const generated = await runLocalScannerJob(track, file, ["waveform"], null, 95, { updateProgress: false });
    if (generated?.waveformBands?.length) {
      track.waveformBands = generated.waveformBands;
      if (!track.waveform?.length && generated.waveform?.length) track.waveform = generated.waveform;
      drawRowWaveforms(track.id);
      if (selectedId === track.id) { drawDockWaveform(track); drawWaveform(track); }
      scheduleTrackSave(track);
    }
  } catch {
    // peaks-only drawing stays
  } finally {
    bandJobs.delete(track.id);
  }
}

// Where the playhead of the shown track is: the player's position, or a seek waiting for the track to load
function dockPlayhead(track, duration) {
  if (pendingSeekTrackId === track.id && pendingSeekRatio !== null) return pendingSeekRatio * duration;
  return track.id === currentAudioId ? player.currentTime || 0 : 0;
}

// The full waveform of the player is decoded in the page from the track's own audio (an AIFF after its first play, once it is prepared)
const dockDetailPending = new Set();
function requestDockDetail(track) {
  if (!track || dockDetailPending.has(track.id) || !mediaFiles.has(track.id)) return;
  if (isAiffFile(mediaFiles.get(track.id)) && !aiffPlaybackPrepared.has(track.id)) return;
  dockDetailPending.add(track.id);
  buildDockDetail(track.id, audioUrlFor(track))
    .then(() => { if (selectedTrack()?.id === track.id) drawDockWaveform(); })
    .catch((error) => console.warn("[dock] full waveform not built", error))
    .finally(() => dockDetailPending.delete(track.id));
}

// Hot cue pads under the player (A-H): a click plays the track from that point, as on a DJ player
let dockCuesKey = "";
function renderDockCues(track) {
  const host = elements.dockCues;
  if (!host) return;
  const cues = track?.autoCues?.cues || [];
  if (cues.length && !player.pending && currentAudioId === track.id && player.readyState >= 1) prepareCueAudio(track);
  const key = (track?.id || "") + JSON.stringify(cues);
  if (key === dockCuesKey) return;
  dockCuesKey = key;
  queueCueTrack(track);
  const canSet = Boolean(track && mediaFiles.has(track.id));
  host.replaceChildren(...Array.from({ length: 8 }, (_, number) => {
    const cue = cues.find((item) => item.num === number);
    const letter = String.fromCharCode(65 + number);
    const pad = document.createElement("div");
    pad.className = "dock-cue" + (cue ? "" : " is-empty");
    const main = document.createElement("button");
    main.type = "button";
    main.className = "dock-cue-main";
    main.textContent = cue ? letter + " " + cue.name : letter;
    pad.append(main);
    if (cue) {
      const [red, green, blue] = cue.color || [40, 226, 20];
      pad.style.setProperty("--cue-color", `rgb(${red} ${green} ${blue})`);
      main.title = letter + " · " + cue.name + " · " + formatDuration(cue.time);
      bindCuePad(main, () => void playFromCue(track.id, cue.time));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "dock-cue-remove";
      remove.textContent = "×";
      remove.title = "Удалить hot cue " + letter;
      remove.setAttribute("aria-label", "Удалить hot cue " + letter);
      remove.addEventListener("click", (event) => { event.stopPropagation(); void removeHotCue(track.id, number); });
      pad.append(remove);
    } else {
      main.disabled = !canSet;
      main.title = "Поставить hot cue " + letter + " в место курсора" + (quantize.on ? " (по сетке)" : "");
      main.addEventListener("click", () => void setHotCue(track.id, number));
    }
    return pad;
  }));
}

// Hot cues by hand: an empty pad stores the playhead (snapped to the grid while QUANTIZE is on), × removes a cue
const PAD_COLORS = [[40, 226, 20], [48, 90, 255], [230, 180, 0], [230, 40, 40], [165, 60, 255], [0, 200, 200], [255, 120, 0], [255, 80, 160]];

async function setHotCue(trackId, number) {
  const track = tracks.find((item) => item.id === trackId);
  const duration = track?.duration || (trackId === currentAudioId ? player.duration : 0);
  if (!track || !(duration > 0)) return;
  const time = Math.max(0, Math.min(duration, quantizeTime(track, dockPlayhead(track, duration))));
  const base = track.autoCues || { bpm: Number(track.bpm) || null, firstBeat: 0, beatsPerBar: 4, cues: [] };
  const cues = (base.cues || []).filter((cue) => cue.num !== number);
  cues.push({ num: number, kind: "manual", name: "Cue", time: Math.round(time * 1000) / 1000, color: PAD_COLORS[number] });
  cues.sort((first, second) => first.num - second.num);
  track.autoCues = { ...base, cues };
  dockCuesKey = "";
  await saveTrack(track);
  drawDockWaveform(track);
  scheduleRender();
}

async function removeHotCue(trackId, number) {
  const track = tracks.find((item) => item.id === trackId);
  if (!track?.autoCues) return;
  track.autoCues = { ...track.autoCues, cues: (track.autoCues.cues || []).filter((cue) => cue.num !== number) };
  dockCuesKey = "";
  await saveTrack(track);
  drawDockWaveform(track);
  scheduleRender();
}

// QUANTIZE (as on a CDJ): the playhead lands on the grid after a drag or a click, and a hot cue set by hand sits on the grid.
// The step is a part of a beat (1/4, 1/2), a beat, or a bar. The grid is Auto Cue's (tempo with decimals and the first beat),
// or the track's BPM from its start when there is none.
const QUANTIZE_KEY = "oa-dock-quantize";
const quantize = (() => {
  try { return { on: false, step: 1, ...JSON.parse(localStorage.getItem(QUANTIZE_KEY) || "{}") }; } catch { return { on: false, step: 1 }; }
})();

function quantizeTime(track, time) {
  if (!quantize.on) return time;
  const bpm = Number(track?.autoCues?.bpm || track?.bpm);
  if (!(bpm >= 40 && bpm <= 300)) return time;
  const first = Number(track?.autoCues?.firstBeat) || 0;
  const step = 60 / bpm * quantize.step;
  return first + Math.round((time - first) / step) * step;
}

function renderQuantize() {
  elements.dockQuantize.setAttribute("aria-pressed", String(quantize.on));
  elements.dockQuantizeStep.value = String(quantize.step);
  dockCuesKey = "";
}

function initQuantize() {
  renderQuantize();
  const save = () => { try { localStorage.setItem(QUANTIZE_KEY, JSON.stringify(quantize)); } catch { /* private window */ } renderQuantize(); renderDockCues(selectedTrack()); };
  elements.dockQuantize.addEventListener("click", () => { quantize.on = !quantize.on; save(); });
  elements.dockQuantizeStep.addEventListener("change", () => { quantize.step = Number(elements.dockQuantizeStep.value) || 1; save(); });
}

// Linked tracks are not necessarily loaded after reopening the library.
let cueLoadTimer;
function queueCueTrack(track) {
  clearTimeout(cueLoadTimer);
  if (!track?.autoCues?.cues?.length || currentAudioId === track.id || !hasTrackMedia(track.id)) return;
  if (desktopShell && document.body.dataset.libraryReady !== "yes") return;
  cueLoadTimer = setTimeout(async () => {
    if (selectedId !== track.id || currentAudioId === track.id) return;
    try {
      const file = await loadTrackMedia(track.id);
      if (file && isAiffFile(file) && selectedId === track.id) await prepareLocalPlayback(track);
      if (file && selectedId === track.id && currentAudioId !== track.id) ensurePlayerTrackLoaded(track);
    } catch { /* a manual play will report missing media */ }
  }, 120);
}
document.addEventListener("oa:library-ready", () => queueCueTrack(selectedTrack()));

// Limit the stereo PCM buffer to one ordinary-length track. Decode compressed
// formats with the same local decoder used by Auto Cue (including MP3 delay).
function prepareCueAudio(track) {
  const file = mediaFiles.get(track.id);
  const duration = player.duration;
  if (!file || !(duration > 0 && duration <= 480) || file.size > 128 * 1024 * 1024) return;
  player.unlock?.();
  void player.prepare(async signal => {
    const pcm = /[.]wav$/i.test(file.name) ? file :
      await requestLocalAudioWav(file, { sampleRate: 44100, channels: 2, threads: 1, signal });
    if (signal.aborted || pcm.size > 128 * 1024 * 1024) return;
    const bytes = await pcm.arrayBuffer();
    if (signal.aborted) return;
    const decoded = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(bytes);
    if (decoded.numberOfChannels <= 2 && Math.abs(decoded.duration - duration) < 0.25) return decoded;
  });
}

async function playFromCue(trackId, time) {
  const track = tracks.find((item) => item.id === trackId);
  if (!track) return;
  const requestId = ++playbackRequestId;
  try {
    if (currentAudioId !== trackId) {
      const file = await loadTrackMedia(trackId);
      if (requestId !== playbackRequestId || selectedId !== trackId) return;
      if (!file) throw new Error("Файл недоступен в локальном хранилище.");
      if (isAiffFile(file) && !aiffPlaybackPrepared.has(trackId)) await prepareLocalPlayback(track);
      if (requestId !== playbackRequestId || selectedId !== trackId || !ensurePlayerTrackLoaded(track)) return;
    }
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  const go = () => {
    if (requestId !== playbackRequestId || currentAudioId !== trackId || selectedId !== trackId) return;
    pendingSeekRatio = null;
    pendingSeekTrackId = null;
    void player.cue(time).catch(error => {
      if (error.name !== "AbortError" && requestId === playbackRequestId) toast(error.message, "warning");
    });
  };
  if (player.readyState >= 1) go();
  else player.addEventListener("loadedmetadata", go, { once: true });
}

// Wheel: zoom (around the playhead). Whole track shown: a click or a drag seeks to that point.
// Zoomed in: the playhead stays centred, so dragging the waveform left or right scrolls the track under it, as on a DJ player.
function dockPointer(event) {
  const track = selectedTrack();
  const duration = track?.duration || (track?.id === currentAudioId ? player.duration : 0);
  if (!track || !(duration > 0)) return null;
  const rect = elements.dockWaveform.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  const shown = dockDetail(track.id) ? dockShown(track.id, duration, dockPlayhead(track, duration)) : { start: 0, span: duration, zoomed: false };
  return { track, duration, ratio, width: rect.width, shown, time: shown.start + ratio * shown.span };
}

function initDockWaveInput() {
  const wrap = elements.dockWaveform.parentElement;
  wrap.addEventListener("wheel", (event) => {
    const point = dockPointer(event);
    if (!point || !dockDetail(point.track.id)) return;
    event.preventDefault();
    zoomDock(point.track.id, point.duration, event.deltaY > 0 ? 1.25 : 0.8);
    drawDockWaveform(point.track);
  }, { passive: false });
  let drag = null;
  const seekTo = (time, duration) => seekToRatio(Math.min(1, Math.max(0, time / duration)));
  const seekSnapped = (time, duration, track) => seekTo(quantizeTime(track, time), duration);
  wrap.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || elements.dockLine.disabled) return;
    const point = dockPointer(event);
    if (!point) return;
    wrap.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, playhead: dockPlayhead(point.track, point.duration), moved: false, point };
    if (!point.shown.zoomed) seekSnapped(point.time, point.duration, point.track);
  });
  wrap.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const { point } = drag;
    if (Math.abs(event.clientX - drag.x) > 3) drag.moved = true;
    if (point.shown.zoomed) {
      if (drag.moved) seekTo(drag.playhead - (event.clientX - drag.x) / point.width * point.shown.span, point.duration);  // the waveform follows the hand
    } else {
      const now = dockPointer(event);
      if (now) seekSnapped(now.time, now.duration, now.track);
    }
    drawDockWaveform(point.track);
  });
  const release = (event) => {
    if (drag && drag.point.shown.zoomed && !drag.moved) {
      const now = dockPointer(event);
      if (now) seekSnapped(now.time, now.duration, now.track);  // a click on the zoomed waveform jumps there and centres it
    } else if (drag && drag.point.shown.zoomed && quantize.on) {
      const { track, duration } = drag.point;
      seekSnapped(dockPlayhead(track, duration), duration, track);  // the waveform settles with the playhead on the grid
      drawDockWaveform(track);
    }
    drag = null;
  };
  wrap.addEventListener("pointerup", release);
  wrap.addEventListener("pointercancel", () => { drag = null; });
  wrap.addEventListener("dblclick", () => {
    const track = selectedTrack();
    const duration = track?.duration || player.duration;
    if (!track || !(duration > 0)) return;
    zoomDock(track.id, duration, Infinity);
    drawDockWaveform(track);
  });
  // timeupdate comes 4 times a second: too jumpy for a zoomed waveform, so it is redrawn every frame while playing
  let frame = 0;
  const loop = () => {
    frame = 0;
    if (player.paused) return;
    phraseLoop.check();
    const track = selectedTrack();
    if (track?.id === currentAudioId && dockDetail(track.id)) drawDockWaveform(track);
    frame = requestAnimationFrame(loop);
  };
  player.addEventListener("play", () => { if (!frame) frame = requestAnimationFrame(loop); });
}

const renderPhrases = createPhraseStrip(byId("dock-phrases"), playFromCue, formatDuration, byId("dock-phrase-position"));
const loopButton = byId("dock-phrase-loop");
const phraseLoop = bindPhraseLoop(loopButton, player, () => selectedTrack()?.autoCues?.phrases);
let loopTrack = null;

function drawDockWaveform(track = selectedTrack()) {
  const canvas = elements.dockWaveform;
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const scale = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  const pixelWidth = Math.round(bounds.width * scale);
  const pixelHeight = Math.round(bounds.height * scale);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const context = canvas.getContext("2d");
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  renderDockCues(track);
  const duration = track?.duration || (track?.id === currentAudioId ? player.duration : 0);
  const detail = track ? dockDetail(track.id) : null;
  const playhead = track ? dockPlayhead(track, duration) : 0;
  const shown = detail && duration > 0 ? dockShown(track.id, duration, playhead) : { start: 0, span: duration };
  renderPhrases(track, shown, playhead);
  if (loopTrack !== track?.autoCues?.phrases) {
    loopTrack = track?.autoCues?.phrases;
    phraseLoop.clear();
    loopButton.hidden = !loopTrack?.length;
  }
  if (track && !detail) requestDockDetail(track);
  if (detail && Number.isFinite(duration) && duration > 0) {
    // the full waveform: zoomable, following the playhead while it plays

    drawDockDetail(context, bounds.width, bounds.height, detail, shown);
    drawBeatGrid(context, bounds.width, bounds.height, track, duration, shown);
    drawCueMarkers(context, bounds.width, bounds.height, track.autoCues?.cues, duration, shown);
    if (track.id === currentAudioId || shown.zoomed) {
      const x = Math.round((playhead - shown.start) / shown.span * bounds.width) + .5;
      context.strokeStyle = "#ffffff";
      context.lineWidth = 1.5;
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x, bounds.height);
      context.stroke();
    }
    return;
  }
  if (bandsOf(track) && duration > 0) drawDockDetail(context, bounds.width, bounds.height, detailFromBands(bandsOf(track), duration), { start: 0, span: duration }, "loading");  // grey until the full waveform is ready
  else if (bandsOf(track)) drawFrequencyBars(context, bounds.width, bounds.height, bandsOf(track));
  if (track) drawBeatGrid(context, bounds.width, bounds.height, track, track.duration || player.duration);
  if (track) drawCueMarkers(context, bounds.width, bounds.height, track.autoCues?.cues, track.duration || player.duration);
  const ratio = track?.id === currentAudioId && Number.isFinite(player.duration) && player.duration > 0
    ? player.currentTime / player.duration : 0;
  if (track && track.id === currentAudioId) {
    context.strokeStyle = "#c7b7ff";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(Math.round(ratio * bounds.width) + .5, 0);
    context.lineTo(Math.round(ratio * bounds.width) + .5, bounds.height);
    context.stroke();
  }
}

function drawWaveform(track) {
  const canvas = elements.waveform;
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const scale = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  canvas.width = Math.round(bounds.width * scale);
  canvas.height = Math.round(bounds.height * scale);
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  context.clearRect(0, 0, bounds.width, bounds.height);
  context.strokeStyle = "#343a5c";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, Math.floor(bounds.height / 2) + .5);
  context.lineTo(bounds.width, Math.floor(bounds.height / 2) + .5);
  context.stroke();
  const center = bounds.height / 2;
  const ratio = pendingSeekTrackId === track?.id && pendingSeekRatio !== null
    ? pendingSeekRatio
    : track?.id === currentAudioId && Number.isFinite(player.duration) && player.duration > 0 ? player.currentTime / player.duration : 0;
  if (bandsOf(track)) {
    drawFrequencyBars(context, bounds.width, bounds.height, bandsOf(track), ratio);
  } else if (track?.waveform?.length) {
    const step = bounds.width / track.waveform.length;
    context.fillStyle = "#67d8f4";
    for (let index = 0; index < track.waveform.length; index += 1) {
      const amplitude = Math.max(1.2, track.waveform[index] * bounds.height * .44);
      context.globalAlpha = index / track.waveform.length < ratio ? .98 : .65;
      context.fillRect(index * step + step * .24, center - amplitude, Math.max(1, step * .52), amplitude * 2);
    }
  }
  drawBeatGrid(context, bounds.width, bounds.height, track, track?.duration || player.duration);
  context.globalAlpha = 1;
  if (track && (track.id === currentAudioId || pendingSeekTrackId === track.id)) {
    context.strokeStyle = "#c7b7ff";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(Math.round(ratio * bounds.width) + .5, 0);
    context.lineTo(Math.round(ratio * bounds.width) + .5, bounds.height);
    context.stroke();
  }
}

function drawRowWaveforms(onlyTrackId = null) {
  const singleCanvas = onlyTrackId ? trackRowElements.get(onlyTrackId)?.querySelector("canvas[data-waveform-track]") : null;
  const canvases = singleCanvas ? [singleCanvas] : onlyTrackId ? [] : elements.trackRows.querySelectorAll("canvas[data-waveform-track]");
  const tracksById = onlyTrackId ? null : new Map(tracks.map((track) => [track.id, track]));
  const scrollBounds = !onlyTrackId ? elements.trackScroll?.getBoundingClientRect() : null;
  for (const canvas of canvases) {
    const id = canvas.dataset.waveformTrack;
    if (onlyTrackId && id !== onlyTrackId) continue;
    if (scrollBounds) {
      const bounds = canvas.getBoundingClientRect();
      if (bounds.bottom < scrollBounds.top - 90 || bounds.top > scrollBounds.bottom + 90) continue;
    }
    const track = onlyTrackId ? tracks.find((item) => item.id === id) : tracksById.get(id);
    if (!track) continue;
    canvas.dataset.drawn = "1";
    const context = canvas.getContext("2d");
    const width = canvas.width;
    const height = canvas.height;
    const center = height / 2;
    context.clearRect(0, 0, width, height);
    context.strokeStyle = "#373d5e";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(0, center + .5);
    context.lineTo(width, center + .5);
    context.stroke();
    const ratio = pendingSeekTrackId === track.id && pendingSeekRatio !== null
      ? pendingSeekRatio
      : track.id === currentAudioId && player.duration > 0 ? player.currentTime / player.duration : 0;
    const duration = track.id === currentAudioId && Number.isFinite(player.duration) && player.duration > 0 ? player.duration : track.duration || 0;
    canvas.setAttribute("aria-valuenow", String(Math.round(ratio * 1000)));
    canvas.setAttribute("aria-valuetext", formatDuration(ratio * duration) + " из " + formatDuration(duration));
    canvas.title = track.waveformError
      ? "Ошибка построения волны. Нажми, чтобы повторить: " + track.waveformError
      : "Нажми или используй стрелки для перемотки";
    if (!track.waveformBands?.length && !track.waveform?.length) {
      context.fillStyle = track.waveformError ? "#ed9a66" : "#56615e";
      for (let marker = 1; marker < 8; marker += 1) context.fillRect(Math.round(marker * width / 8), center - 1, 1, 2);
      if (track.id === currentAudioId || pendingSeekTrackId === track.id) context.fillRect(Math.round(ratio * width), 1, 1, height - 2);
      continue;
    }
    if (bandsOf(track)) {
      drawFrequencyBars(context, width, height, bandsOf(track), ratio);
    } else {
      const columns = Math.min(64, track.waveform.length);
      const step = width / columns;
      for (let column = 0; column < columns; column += 1) {
        const start = Math.floor(column * track.waveform.length / columns);
        const end = Math.max(start + 1, Math.floor((column + 1) * track.waveform.length / columns));
        let peak = 0;
        for (let index = start; index < Math.min(track.waveform.length, end); index += 1) peak = Math.max(peak, track.waveform[index]);
        const amplitude = Math.max(1, peak * height * .42);
        context.fillStyle = column / columns < ratio ? "#67d8f4" : "#8992b2";
        context.fillRect(column * step + .5, center - amplitude, Math.max(1, step - 1), amplitude * 2);
      }
    }
    drawBeatGrid(context, width, height, track, track.duration || player.duration);
    if (track.id === currentAudioId) {
      context.fillStyle = "#c7b7ff";
      context.fillRect(Math.round(ratio * width), 1, 1, height - 2);
    }
  }
}

function initWaveStyleSwitch() {
  const legend = document.querySelector(".waveform-legend");
  const buttons = [...document.querySelectorAll("[data-wave-style]")];
  const apply = () => {
    legend?.setAttribute("data-wave-style", waveStyle());
    buttons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.waveStyle === waveStyle())));
  };
  buttons.forEach((button) => button.addEventListener("click", () => {
    if (!WAVE_STYLES.includes(button.dataset.waveStyle)) return;
    setWaveStyle(button.dataset.waveStyle);
    apply();
    drawWaveform(selectedTrack());
    drawRowWaveforms();
    drawDockWaveform();
  }));
  apply();
}

function seekToRatio(ratio) {
  const track = selectedTrack();
  if (!track || !ensurePlayerTrackLoaded(track)) return;
  const requestedRatio = Number(ratio);
  const nextRatio = Math.max(0, Math.min(1, Number.isFinite(requestedRatio) ? requestedRatio : 0));
  const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0;
  let seekApplied = false;
  if (player.readyState >= 1 && duration > 0) {
    try {
      player.currentTime = nextRatio * duration;
      seekApplied = true;
    } catch {
      seekApplied = false;
    }
  }
  if (seekApplied) {
    pendingSeekRatio = null;
    pendingSeekTrackId = null;
  } else {
    pendingSeekRatio = nextRatio;
    pendingSeekTrackId = track.id;
  }
  const value = String(Math.round(nextRatio * 1000));
  const durationForLabel = duration || track.duration || 0;
  const valueText = formatDuration(nextRatio * durationForLabel) + " из " + formatDuration(durationForLabel);
  elements.playerLine.value = value;
  elements.waveformSeek.value = value;
  elements.dockLine.value = value;
  elements.playerLine.style.setProperty("--player-progress", nextRatio * 100 + "%");
  elements.playerLine.setAttribute("aria-valuetext", valueText);
  elements.waveformSeek.setAttribute("aria-valuetext", valueText);
  elements.dockLine.setAttribute("aria-valuetext", valueText);
  drawWaveform(track);
  drawRowWaveforms(track.id);
  drawDockWaveform(track);
}

function seekFromSlider(event) {
  seekToRatio(Number(event.currentTarget.value) / 1000);
}

function renderDetails() {
  const track = selectedTrack();
  if (!track) {
    pendingSeekRatio = null;
    pendingSeekTrackId = null;
    player.pause();
    currentAudioId = null;
    player.removeAttribute("src");
    player.load();
    elements.focusTitle.textContent = "Выбери трек";
    elements.focusArtist.textContent = "Сигнал появится после импорта";
    elements.playTrack.disabled = true;
    elements.restartTrack.disabled = true;
    elements.stopTrack.disabled = true;
    elements.deleteSelectedTrack.disabled = true;
    byId("reanalyze-track").disabled = true;
    elements.trackDuration.textContent = "--:--";
    elements.playTime.textContent = "00:00";
    elements.metricSource.textContent = "ОЖИДАЮТ АНАЛИЗА";
    elements.playerLine.style.setProperty("--player-progress", "0%");
    elements.playerLine.disabled = true;
    elements.waveformSeek.disabled = true;
    elements.playerLine.value = "0";
    elements.waveformSeek.value = "0";
    elements.playerLine.setAttribute("aria-valuetext", "00:00 из --:--");
    elements.waveformSeek.setAttribute("aria-valuetext", "00:00 из --:--");
    elements.metricBpm.textContent = "—";
    elements.metricKey.textContent = "—";
    elements.metricCamelot.textContent = "CAMELOT —";
    elements.metricEnergy.textContent = "—";
    elements.metricEnergyLabel.textContent = "ПО ШКАЛЕ 0–100";
    elements.genreAgreement.textContent = "—";
    elements.genreAgreement.removeAttribute("data-confidence");
    elements.confidenceNote.textContent = "Запусти локальную модель, чтобы сравнить три участка трека.";
    elements.genreAlternatives.innerHTML = "";
    renderSegments(null);
    renderGenreOptions(null);
    renderGenreLearningAction(null);
    elements.editArtist.value = "";
    for (const id of ["edit-album", "edit-year", "edit-label", "edit-comment"]) byId(id).value = "";
    elements.editTitle.value = "";
    elements.editBpm.value = "";
    elements.editKey.value = "";
    elements.transitionList.innerHTML = "<p>После анализа появятся совместимые по темпу и тональности варианты.</p>";
    elements.waveformCaption.textContent = "Нажми или потяни по волне для перемотки";
    drawWaveform(null);
    return;
  }

  elements.focusTitle.textContent = track.title || track.fileName;
  elements.focusArtist.textContent = [track.artist, track.album].filter(Boolean).join(" · ") || track.fileName;
  if (mediaFiles.has(track.id)) ensurePlayerTrackLoaded(track);
  elements.playTrack.disabled = !hasTrackMedia(track.id);
  elements.restartTrack.disabled = !hasTrackMedia(track.id);
  elements.stopTrack.disabled = !hasTrackMedia(track.id);
  elements.deleteSelectedTrack.disabled = false;
  elements.playerLine.disabled = !hasTrackMedia(track.id);
  elements.waveformSeek.disabled = !hasTrackMedia(track.id);
  byId("reanalyze-track").disabled = analysisInProgress || !hasTrackMedia(track.id);
  elements.trackDuration.textContent = formatDuration(track.duration);
  elements.metricSource.textContent = track.hybridError
    ? "ГИБРИД · ПОСЛЕДНИЙ ЗАПРОС ОШИБКА"
    : track.hybridStatus === "queued"
    ? t("Онлайн-сверка") + " · " + t("В очереди")
    : track.hybridStatus === "searching"
    ? "ГИБРИД · СВЕРКА В ФОНЕ"
    : track.genreOrigin === "archive"
    ? "BEATPORT · ЛОКАЛЬНЫЙ КАТАЛОГ"
    : track.hybridStatus === "local"
    ? "ЖАНР · ЛОКАЛЬНАЯ ПАМЯТЬ"
    : track.hybridResult
    ? "ГИБРИД · " + (track.hybridResult.sources_used || []).join(" / ").toUpperCase()
    : track.genreOrigin === "manual"
    ? "РУЧНАЯ РАЗМЕТКА"
    : track.genreOrigin === "accepted"
      ? "ПОДТВЕРЖДЕНО ПРИ ЭКСПОРТЕ"
    : track.genreOrigin === "learning"
      ? track.genreVerified ? "ЛИЧНАЯ ПАМЯТЬ · ТОЧНОЕ СОВПАДЕНИЕ" : "ЛИЧНАЯ МОДЕЛЬ · АВТОВЫБОР"
    : track.genreResult
      ? t("Локальный анализ")
      : track.dspAnalyzedAt
        ? "ЛОКАЛЬНЫЕ ИЗМЕРЕНИЯ"
        : track.genre
          ? "ТЕГИ ИЗ ФАЙЛА"
          : "ОЖИДАЮТ АНАЛИЗА";
  elements.metricBpm.textContent = Number.isFinite(track.bpm) ? String(Math.round(track.bpm)) : "—";
  const gridBpm = track.autoCues?.bpm ?? track.bpm;
  elements.metricBpm.title = Number.isFinite(gridBpm) ? gridBpm.toFixed(3) + " BPM" : "";
  elements.metricKey.textContent = track.key || "—";
  elements.metricCamelot.textContent = "CAMELOT " + (track.camelot || "—");
  elements.metricEnergy.textContent = Number.isFinite(track.energy) ? String(track.energy) : "—";
  elements.metricEnergy.classList.toggle("energy-value", Number.isFinite(track.energy));
  elements.metricEnergyLabel.textContent = Number.isFinite(track.energy)
    ? ({ low: "НИЗКАЯ", medium: "СРЕДНЯЯ", high: "ВЫСОКАЯ" }[track.energyLabel] || "ЭНЕРГИЯ")
    : "ПО ШКАЛЕ 0–100";

  const result = track.genreResult;
  const segmentCount = (result?.zeroShotTop && result?.offlineV2?.windows) || result?.segments?.length || 3;
  elements.genreAgreement.textContent = result ? Math.round(result.agreement * segmentCount) + "/" + segmentCount : "—";
  if (result) elements.genreAgreement.dataset.confidence = result.confidence;
  else elements.genreAgreement.removeAttribute("data-confidence");
  elements.confidenceNote.textContent = track.hybridError
    ? track.hybridError + ". Локальные результаты сохранены."
    : track.hybridResult
    ? "Сверка источников: " + ((track.hybridResult.sources_used || []).join(", ") || "нет") + " · уверенность жанра: " + (track.hybridResult.genre_confidence || "низкая") + ". Проверь результат на слух."
      + (track.hybridResult.genre_evidence?.summary ? " " + track.hybridResult.genre_evidence.summary : "") + hybridSourceNotes(track.hybridResult)
    : result
    ? result.confidence === "low"
      ? "Модель не смогла уверенно различить близкие стили. Это подсказки, а не автосортировка; выбери жанр вручную."
      : result.agreement >= .8
        ? "Сегменты сходятся, но модель не гарантирует стиль. Сравни варианты и проверь результат на слух."
        : "Фрагменты расходятся: проверь смены секций и выбери метку вручную."
    : track.analysisError || "Запусти локальную модель, чтобы сравнить три участка трека.";
  if (["exact", "source-exact"].includes(result?.learningMatch?.type)) {
    elements.confidenceNote.textContent = result.learningMatch.type === "exact"
      ? "Эта аудиозапись уже размечена тобой ранее: "
      : "Точная копия трека уже проверялась через " + (result.learningMatch.source || "источник") + " и найдена в локальной базе: ";
    elements.confidenceNote.textContent += [result.learningMatch.primary, result.learningMatch.secondary].filter(Boolean).join(" / ") + ".";
  } else if (result?.learningMatch?.type === "automatic") {
    elements.confidenceNote.textContent = "Личная модель автоматически выбрала "
      + [result.learningMatch.primary, result.learningMatch.secondary].filter(Boolean).join(" / ")
      + " по " + result.learningMatch.correctedCount + " близким ручным исправлениям. Уверенность пока средняя; необычный трек проверь на слух.";
  } else if (["suggestion", "learned"].includes(result?.learningMatch?.type)) {
    elements.confidenceNote.textContent += " Память похожих треков подсказывает: "
      + [result.learningMatch.primary, result.learningMatch.secondary].filter(Boolean).join(" / ") + ".";
  }
  if (result?.performance) {
    if (result.cacheHit) {
      elements.confidenceNote.textContent += " Профиль восстановлен из локального кэша; повторный запуск модели не нужен.";
    } else {
      const inferenceSeconds = (result.performance.inferenceMs / 1000).toFixed(1);
      elements.confidenceNote.textContent += " Модель: " + inferenceSeconds + " с, запусков: "
        + result.performance.modelCalls + ", пакет: " + result.performance.batchSize + ".";
      if (result.performance.audioEmbeddingMs) {
        elements.confidenceNote.textContent += " Звуковой отпечаток для личной памяти: "
          + (result.performance.audioEmbeddingMs / 1000).toFixed(1) + " с.";
      }
      if (result.embeddingError) {
        elements.confidenceNote.textContent += " Личная память похожих треков временно недоступна: " + result.embeddingError;
      }
    }
  }
  if (result?.offlineV2 && result.zeroShotTop) {
    const ref = result.offlineV2.reference;

    if (ref) {
      const origin = ref.source === "reviewed" ? "проверено автором" : ["Beatport", "Discogs", "MusicBrainz", "Apple", "Last.fm"].includes(ref.source) ? ref.source : "архив разметки";
      elements.confidenceNote.textContent += " Совпадение файла · " + origin + " · " + [ref.genre, ref.secondary].filter(Boolean).join(" | ") + ".";
    }
    elements.confidenceNote.textContent += " Прогноз по звуку · " + result.offlineV2.top.slice(0, 3).map(x => x.genre).join(" / ") + ".";
  }
  if (result?.archive) {
    const { genre, secondary, trackId } = result.archive;
    elements.confidenceNote.textContent += " Архив Beatport №" + trackId + " · " +
      [genre, secondary].filter(Boolean).join(" | ") + " · совпадение по метаданным.";
  }
  if (result?.offlineError) elements.confidenceNote.textContent += " Профиль недоступен: " + result.offlineError;
  if (track.analysisPerformance && Number.isFinite(track.analysisPerformance.totalMs)) {
    const timings = [
      [t("декод"), track.analysisPerformance.decodeMs],
      [t("сигнал"), track.analysisPerformance.dspMs],
      [t("жанр"), track.analysisPerformance.genreMs]
    ].filter(([, duration]) => Number.isFinite(duration))
      .map(([label, duration]) => label + " " + (duration / 1000).toFixed(1) + " " + t("с"));
    // built from pieces the dictionary knows: the whole sentence (with the numbers) is not a phrase it could look up
    elements.confidenceNote.textContent += " " + t("Замер трека") + ": " + timings.join(" · ")
      + " · " + t("всего") + " " + (track.analysisPerformance.totalMs / 1000).toFixed(1) + " " + t("с") + ".";
  }
  renderSegments(result);
  renderAlternatives(result);
  renderGenreOptions(track);
  renderGenreLearningAction(track);
  elements.editArtist.value = track.artist ?? "";
  elements.editTitle.value = track.title ?? "";
  elements.editBpm.value = Number.isFinite(track.bpm) ? String(track.bpm) : "";
  elements.editKey.value = track.camelot || track.key || "";
  byId("edit-album").value = track.album ?? "";
  byId("edit-year").value = track.year ?? "";
  byId("edit-label").value = track.label ?? "";
  byId("edit-comment").value = track.comment ?? "";
  elements.waveformCaption.textContent = track.waveform?.length ? "ЛОКАЛЬНАЯ ФОРМА · НАЖМИ ИЛИ ПОТЯНИ ДЛЯ ПОИСКА" : "Форма построится при открытии · перемотка доступна";
  renderTransitions(track);
  drawWaveform(track);
  updatePlayerProgress();
}

function scheduleRender() {
  if (scheduledRenderFrame !== null) return;
  scheduledRenderFrame = requestAnimationFrame(() => {
    scheduledRenderFrame = null;
    render();
  });
}

// Opened set: the full ordered list of what is in it, including tracks that come from the DJ library folders and so are not rows of the table.
let updateSetLayout;
function renderSetContents() {
  const box = byId("set-contents");
  const playlist = activeFilter.startsWith("playlist:") ? playlists.find((item) => item.id === activeFilter.slice(9)) : null;
  if (!box) return;
  updateSetLayout?.(playlist || null);
  if (!playlist) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const byTrackId = new Map(tracks.map((track) => [track.id, track]));
  const entries = [
    ...playlist.trackIds.map((id) => byTrackId.get(id)).filter(Boolean),
    ...(playlist.libraryEntries ?? [])
  ];
  const line = (track) => [track.artist, track.title || track.fileName].filter(Boolean).join(" — ") || track.path || "";
  const detail = (track) => [Number.isFinite(track.bpm) ? Math.round(track.bpm) + " BPM" : "", track.camelot || track.key || "", track.genre || ""].filter(Boolean).join(" · ");
  box.hidden = false;
  box.innerHTML = '<div class="set-contents-head"><strong>' + escapeHtml("Сет · " + playlist.name) + "</strong><span>" + entries.length + " "
    + (entries.length === 1 ? "трек" : entries.length < 5 ? "трека" : "треков") + "</span></div>"
    + '<ol class="set-contents-list">' + entries.map((track) => "<li><span>" + escapeHtml(line(track)) + "</span><em>" + escapeHtml(detail(track)) + "</em></li>").join("") + "</ol>";
}

// Background events (a wave finished, a track was saved) ask for a full redraw (~140 ms); while the list is moving that is held back
// until it rests, so scrolling is never interrupted.
let lastTrackScrollAt = 0;
let deferredRenderTimer = 0;
let lastFullRenderAt = 0;
let lastUserInputAt = 0;
for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => { lastUserInputAt = performance.now(); }, { capture: true, passive: true });

function render() {
  if (performance.now() - lastTrackScrollAt < 220) {
    clearTimeout(deferredRenderTimer);
    deferredRenderTimer = setTimeout(render, 240);
    return;
  }
  // during a scan finished tracks asked for a full redraw about 3 times a second; rebuilding the table, genre filters and lists that
  // often fragmented the window's memory (+0.75 MB per track, several GB over a big library). Now at most once a second, except right
  // after a click or key press so the program still answers at once.
  const sinceRender = performance.now() - lastFullRenderAt;
  if (analysisInProgress && sinceRender < 1000 && performance.now() - lastUserInputAt > 400) {
    clearTimeout(deferredRenderTimer);
    deferredRenderTimer = setTimeout(render, 1000 - sinceRender);
    return;
  }
  lastFullRenderAt = performance.now();
  clearTimeout(deferredRenderTimer);
  deferredRenderTimer = 0;
  if (scheduledRenderFrame !== null) {
    cancelAnimationFrame(scheduledRenderFrame);
    scheduledRenderFrame = null;
  }
  renderNavigation();
  renderSetContents();
  renderGenreSummary();
  renderRows();
  renderDetails();
  renderPlayerDock();
  renderTelemetryWidget();
  syncFolderViewVisibility();
}

// ---- Spectrum window and bitrate scan -------------------------------------------------------------------------------------------------
const SPECTRUM_ICON = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 15V9m3 6V5m3 10V8m3 7V3m3 12v-5m3 5V7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

function bitrateCellHtml(track) {
  return '<span class="bitrate-wrap">' + fileBitrateHtml(track, escapeHtml) + '<button class="spectrum-button" type="button" data-open-spectrum="' + escapeHtml(track.id)
    + '" title="Открыть спектр трека (как в Spek)" aria-label="Открыть спектр: ' + escapeHtml(track.title || track.fileName) + '">' + SPECTRUM_ICON + "</button></span>";
}

function updateTrackQualityCells(track) {
  const row = trackRowElements.get(track.id);
  if (!row) return;
  const bitrate = row.querySelector('[data-column="bitrate"]');
  const scanned = row.querySelector('[data-column="scanned"]');
  if (bitrate) bitrate.innerHTML = bitrateCellHtml(track);
  if (scanned) scanned.innerHTML = qualityBadgeHtml(track, escapeHtml);
}

// One request to the local server: the file goes up as it is, the answer is JSON.
function postAudio(path, file, extension, signal) {
  return fetchLocal(path, { method: "POST", signal, body: file, headers: { "X-Audio-Extension": extension } });
}

let spectrumView = null;
let qualityScan = { controller: null };

async function scanTrackQuality(track, signal) {
  const file = await loadTrackMedia(track.id).catch(() => null);
  if (!file) throw new Error("Аудиофайл недоступен");
  const extension = (track.fileName.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || "wav";
  track.quality = await requestQualityScan(file, extension, { signal, post: postAudio });
  scheduleTrackSave(track);
  updateTrackQualityCells(track);
}

async function runQualityScan(targets) {
  if (qualityScan.controller) {
    qualityScan.controller.abort();
    return;
  }
  const list = targets.filter((track) => hasTrackMedia(track.id));
  if (!list.length) {
    toast("Нет треков с аудиофайлом для проверки.", "warning");
    return;
  }
  const controller = new AbortController();
  qualityScan.controller = controller;
  const label = byId("scan-quality-label");
  const button = byId("scan-quality-button");
  button.classList.add("is-busy");
  label.textContent = "Остановить 0/" + list.length;
  const result = await scanTracks(list, (track) => scanTrackQuality(track, controller.signal), {
    signal: controller.signal,
    onProgress: ({ done, failed, total }) => {
      const finished = done + failed;
      label.textContent = "Остановить " + finished + "/" + total;
    }
  });
  qualityScan.controller = null;
  button.classList.remove("is-busy");
  label.textContent = "Проверить битрейт";
  const fakes = list.filter((track) => ["lossless_fake", "lossless_restored", "lossy_restored"].includes(track.quality?.verdict)).length;
  const parts = [controller.signal.aborted ? "Проверка остановлена." : "Проверка завершена.", "Проверено: " + result.done + "."];
  if (result.failed) parts.push("С ошибкой: " + result.failed + ".");
  if (fakes) parts.push("Подозрительных файлов: " + fakes + ".");
  toast(parts.join(" "), result.failed || fakes ? "warning" : "");
}

function scanSelectionOrVisible() {
  const marked = tracks.filter((track) => selectedForSet.has(track.id));
  void runQualityScan(marked.length ? marked : windowTracks.length ? windowTracks : tracks.filter(listedInView));
}

function updateTrackStatusCell(track) {
  const cell = trackRowElements.get(track.id)?.querySelector('[data-column="status"]');
  if (!cell) return;
  const status = trackStatus(track);
  cell.innerHTML = '<span class="signal-status" data-status="' + escapeHtml(status.state) + '">' + escapeHtml(status.label) + '</span>';
}

function renderPlayerDock() {
  const track = selectedTrack();
  const hasAudio = Boolean(track && hasTrackMedia(track.id));
  const isCurrent = track?.id === currentAudioId;
  const playing = isCurrent && !player.paused && !player.ended;
  elements.dockTitle.textContent = track?.title || track?.fileName || "Выбери трек";
  elements.dockArtist.textContent = [track?.artist, track?.album].filter(Boolean).join(" · ") || "O.A. Engine";
  elements.dockPlay.disabled = !hasAudio;
  elements.dockRestart.disabled = !hasAudio;
  elements.dockStop.disabled = !hasAudio;
  elements.dockLine.disabled = !hasAudio;
  elements.dockPlay.setAttribute("aria-label", playing ? "Приостановить" : "Воспроизвести");
  elements.dockPlay.innerHTML = playing
    ? '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4h3v12H6zM12 4h3v12h-3z"/></svg>'
    : '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6z"/></svg>';
  const duration = isCurrent && Number.isFinite(player.duration) ? player.duration : track?.duration || 0;
  const currentTime = isCurrent ? player.currentTime || 0 : 0;
  const ratio = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
  elements.dockTime.textContent = formatDuration(currentTime);
  elements.dockDuration.textContent = formatDuration(duration);
  elements.dockLine.value = String(Math.round(ratio * 1000));
  elements.dockLine.setAttribute("aria-valuetext", formatDuration(currentTime) + " из " + formatDuration(duration));
  drawDockWaveform(track);
}

function audioUrlFor(track) {
  if (audioUrls.has(track.id)) return audioUrls.get(track.id);
  const file = mediaFiles.get(track.id);
  if (!file) return "";
  const url = URL.createObjectURL(file);
  audioUrls.set(track.id, url);
  return url;
}

function isAiffFile(file) {
  return /\.(?:aiff|aif)$/i.test(file?.name || "");
}

function audioThreadsForTrack(trackId, totalThreads = activeAudioComputeBudget ?? selectedAudioWorkerCount()) {
  const activeTrackIds = queueProgress.activeTrackIds || [];
  const activeIndex = activeTrackIds.indexOf(trackId);
  if (activeIndex < 0) return totalThreads;
  return distributeComputeWorkers(totalThreads, activeTrackIds.length, activeIndex);
}

let nextAudioDecodeJobId = 1;

async function requestLocalAudioWav(file, { sampleRate = 22050, channels = 1, threads = activeAudioComputeBudget ?? selectedAudioWorkerCount(), signal = null, trackId = null } = {}) {
  const jobId = globalThis.crypto?.randomUUID?.() || "decode-" + Date.now() + "-" + nextAudioDecodeJobId++;
  const cancelRemoteDecode = () => {
    void fetch("/api/audio/decode/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job_id: jobId })
    }).catch(() => {});
  };
  signal?.addEventListener("abort", cancelRemoteDecode, { once: true });
  const response = await fetch("/api/audio/decode?sample_rate=" + sampleRate + "&channels=" + channels, {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-Audio-Threads": String(audioThreadsForTrack(trackId, threads)),
      "X-Audio-Decode-Job-ID": jobId
    },
    body: file,
    signal
  }).finally(() => signal?.removeEventListener("abort", cancelRemoteDecode));
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Локальный декодер ответил HTTP " + response.status);
  }
  return response.blob();
}

async function prepareLocalPlayback(track) {
  if (aiffPlaybackPrepared.has(track.id)) return;
  if (localPlaybackPreparations.has(track.id)) return localPlaybackPreparations.get(track.id);
  const preparation = prepareLocalPlaybackFile(track);
  localPlaybackPreparations.set(track.id, preparation);
  try {
    await preparation;
  } finally {
    if (localPlaybackPreparations.get(track.id) === preparation) localPlaybackPreparations.delete(track.id);
  }
}

async function prepareLocalPlaybackFile(track) {
  const file = await loadTrackMedia(track.id);
  if (!file) return;
  let playableWav;
  try {
    playableWav = await requestLocalAudioWav(file, { sampleRate: 44100, channels: 2 });
  } catch {
    if (!isAiffFile(file)) throw new Error("Локальный декодер не смог подготовить этот формат для воспроизведения.");
    const decoded = decodeAiffPcm(await file.arrayBuffer());
    playableWav = encodePcmWav(decoded);
  }
  const oldUrl = audioUrls.get(track.id);
  const playableUrl = URL.createObjectURL(playableWav);
  if (oldUrl) {
    if (currentAudioId === track.id && player.currentSrc === oldUrl) deferredAudioUrlRevocations.set(track.id, oldUrl);
    else URL.revokeObjectURL(oldUrl);
  }
  audioUrls.set(track.id, playableUrl);
  aiffPlaybackPrepared.add(track.id);
  track.duration = Math.max(0, (playableWav.size - 44) / (44100 * 2 * 2));
}

function ensurePlayerTrackLoaded(track) {
  if (!track || !mediaFiles.has(track.id)) return false;
  const source = audioUrlFor(track);
  if (currentAudioId !== track.id || !player.src || player.src !== source) {
    const previousTrackId = currentAudioId;
    player.pause();
    currentAudioId = track.id;
    player.src = source;
    player.load();
    const retiredUrl = deferredAudioUrlRevocations.get(previousTrackId);
    if (retiredUrl && retiredUrl !== source) {
      URL.revokeObjectURL(retiredUrl);
      deferredAudioUrlRevocations.delete(previousTrackId);
    }
  }
  return true;
}

function updatePlayerProgress() {
  elements.playTime.textContent = formatDuration(player.currentTime || 0);
  const track = selectedTrack();
  const ratio = pendingSeekTrackId === track?.id && pendingSeekRatio !== null
    ? pendingSeekRatio
    : track?.id === currentAudioId && Number.isFinite(player.duration) && player.duration > 0 ? player.currentTime / player.duration : 0;
  const percent = Math.round(ratio * 100);
  const sliderValue = String(Math.round(ratio * 1000));
  elements.playerLine.style.setProperty("--player-progress", percent + "%");
  elements.playerLine.value = sliderValue;
  elements.waveformSeek.value = sliderValue;
  elements.dockLine.value = sliderValue;
  const duration = track?.id === currentAudioId && Number.isFinite(player.duration) && player.duration > 0 ? player.duration : track?.duration || 0;
  const valueText = formatDuration(ratio * duration) + " из " + formatDuration(duration);
  elements.playerLine.setAttribute("aria-valuetext", valueText);
  elements.waveformSeek.setAttribute("aria-valuetext", valueText);
  elements.dockLine.setAttribute("aria-valuetext", valueText);
  if (track) drawWaveform(track);
  drawRowWaveforms(currentAudioId);
  renderPlayerDock();
}

function selectTrack(id) {
  if (id !== selectedId) {
    pendingSeekRatio = null;
    pendingSeekTrackId = null;
  }
  selectedId = id;
  const track = selectedTrack();
  if (track && currentAudioId && currentAudioId !== track.id) player.pause();
  if (track && mediaFiles.has(track.id)) ensurePlayerTrackLoaded(track);
  renderRows();
  renderDetails();
  renderPlayerDock();
  void ensureTrackBands(track);
}

function openTrackDialog(trackId = selectedId, focusGenre = false) {
  if (trackId && trackId !== selectedId) selectTrack(trackId);
  const dialog = byId("track-dialog");
  if (typeof dialog.showModal !== "function") {
    toast("Этот браузер не поддерживает окно правки трека.", "warning");
    return;
  }
  if (!dialog.open) {
    dialog.showModal();
    if (dialog.dataset.positioned !== "true") {
      const bounds = dialog.getBoundingClientRect();
      dialog.style.left = bounds.left + "px";
      dialog.style.top = bounds.top + "px";
      dialog.style.transform = "none";
      dialog.dataset.positioned = "true";
    }
  }
  const track = selectedTrack();
  if (track) {
    window.requestAnimationFrame(() => {
      if (dialog.open && selectedId === track.id) drawWaveform(track);
    });
    if (!track.waveform?.length && track.analysisStatus !== "analyzing") void ensureTrackWaveform(track);
    if (isAiffFile(mediaFiles.get(track.id)) && !aiffPlaybackPrepared.has(track.id)) {
      void prepareLocalPlayback(track).then(() => {
        if (currentAudioId === track.id) ensurePlayerTrackLoaded(track);
        if (selectedId === track.id) renderDetails();
      }).catch((error) => toast("Локальный декодер не подготовил AIFF/AIF: " + error.message, "warning"));
    }
  }
  if (focusGenre) byId("genre-choice-trigger").focus();
}

function ensureTrackWaveform(track, urgent = false) {
  if (!track || track.waveform?.length || !hasTrackMedia(track.id) || track.analysisStatus === "analyzing") return Promise.resolve();
  if (waveformJobs.has(track.id)) {
    const queuedAt = urgent ? waveformQueue.findIndex((entry) => entry.track.id === track.id) : -1;
    if (queuedAt > 0) waveformQueue.unshift(...waveformQueue.splice(queuedAt, 1));
    return waveformJobs.get(track.id);
  }
  let resolveJob;
  const job = new Promise((resolve) => { resolveJob = resolve; });
  waveformJobs.set(track.id, job);
  if (urgent) waveformQueue.unshift({ track, resolve: resolveJob });
  else waveformQueue.push({ track, resolve: resolveJob });
  void drainWaveformQueue();
  return job;
}

async function drainWaveformQueue() {
  if (waveformQueueRunning) return;
  waveformQueueRunning = true;
  const worker = async () => {
    while (waveformQueue.length) {
      const { track, resolve } = waveformQueue.shift();
      try {
        // the row scrolled away while it waited: skip it, it is queued again when the list rests on it
        if (!trackRowElements.has(track.id) && selectedId !== track.id) continue;
        await buildTrackWaveform(track);
      } catch {
        track.waveformError = "Не удалось построить локальную волну";
      } finally {
        waveformJobs.delete(track.id);
        resolve();
      }
    }
  };
  try {
    const slots = trackImportInProgress ? 1 : Math.max(1, resolveWaveformConcurrency(selectedAudioWorkerCount(), waveformQueue.length));
    await Promise.all(Array.from({ length: slots }, worker));
  } finally {
    waveformQueueRunning = false;
    if (waveformQueue.length) void drainWaveformQueue();
  }
}

document.addEventListener("oa:library-ready", () => scheduleVisibleWaveforms());
window.addEventListener("pywebviewready", () => scheduleVisibleWaveforms());
async function buildTrackWaveform(track) {
  if (desktopShell && document.body.dataset.libraryReady !== "yes") return;
  try {
    if (track.linkedMedia && !track.importToken) {
      if (!window.pywebview?.api?.reopen_audio_file) return;
      await renewLinkedToken(track);
    }
    if (track.djVirtual && !track.importToken) track.importToken = (await openDjBaseFile(track.djBasePath).catch(() => null))?.token || "";
    let generated = track.importToken
      ? await requestDesktopWaveform(track.importToken).catch(() => null)
      : null;
    const file = generated ? null : await loadTrackMedia(track.id);
    if ((!file && !generated) || track.analysisStatus === "analyzing") return;
    if (selectedId === track.id && byId("track-dialog").open) {
      elements.waveformCaption.textContent = "СТРОЮ ФОРМУ ЛОКАЛЬНО · ПЕРЕМОТКА УЖЕ ДОСТУПНА";
    }
    if (!generated) {
      try {
        generated = await requestWaveformPeaks(file);
      } catch (waveformError) {
        try {
          generated = await runLocalScannerJob(track, file, ["waveform"], null, 95, { updateProgress: false });
        } catch (scannerError) {
          throw new Error(scannerError.message || waveformError.message);
        }
      }
    }
    track.waveform = generated.waveform || [];
    track.waveformBands = generated.waveformBands || [];
    if (!Number.isFinite(track.duration) || track.duration <= 0) track.duration = generated.duration;
    track.waveformError = "";
    drawRowWaveforms(track.id);
    drawDockWaveform(selectedTrack());
    if (selectedId === track.id) void ensureTrackBands(track);
    if (selectedId === track.id && byId("track-dialog").open) {
      elements.trackDuration.textContent = formatDuration(track.duration);
      elements.waveformCaption.textContent = "ЛОКАЛЬНАЯ ФОРМА · НАЖМИ ИЛИ ПОТЯНИ ДЛЯ ПОИСКА";
      drawWaveform(track);
    }
    scheduleTrackSave(track);
  } catch (error) {
    track.waveformError = error.message || "Не удалось построить волну";
    if (selectedId === track.id && byId("track-dialog").open && !track.waveform?.length) {
      elements.waveformCaption.textContent = "Локальный декодер: " + track.waveformError;
    }
    drawRowWaveforms(track.id);
    await saveTrack(track).catch(() => {});
  }
}

// Waves are built only for the rows the list rests on: rows that just flash past while scrolling are not queued.
let visibleWaveformTimer = 0;
function scheduleVisibleWaveforms() {
  clearTimeout(visibleWaveformTimer);
  visibleWaveformTimer = setTimeout(() => queueVisibleTrackWaveforms(), 250);
}

function queueVisibleTrackWaveforms(limit = 8) {
  const viewport = elements.trackScroll?.getBoundingClientRect() || { top: 0, bottom: window.innerHeight };
  let queued = 0;
  for (const canvas of elements.trackRows.querySelectorAll("canvas[data-waveform-track]")) {
    const bounds = canvas.getBoundingClientRect();
    if (bounds.bottom < viewport.top || bounds.top > viewport.bottom) continue;
    const track = tracks.find((item) => item.id === canvas.dataset.waveformTrack);
    if (!track || track.waveform?.length || track.waveformError || track.analysisStatus === "analyzing") continue;
    void ensureTrackWaveform(track, true);
    queued += 1;
    if (queued >= limit) break;
  }
}

async function ingestFiles(items) {
  if (trackImportInProgress) {
    toast("Импорт уже выполняется. Дождись завершения текущей загрузки.", "warning");
    return;
  }
  const candidates = items.filter((item) => {
    const file = item.file ?? item;
    return file?.size > 0 && isSupportedAudioFile(file);
  });
  if (!candidates.length) {
    toast("Не нашёл аудиофайлы в выбранной папке.", "warning");
    return;
  }
  trackImportInProgress = true;
  // only the same file (same place on disk) counts as already added: the same track kept in two folders is imported twice, and the
  // user decides about such copies later (Duplicates window, duplicate handling on export)
  const identityOf = (item) => (item.path || item.name) + "|" + item.size + "|" + (item.lastModified ?? 0);
  const existing = new Map(tracks.filter((track) => !track.djVirtual).map((track) => [identityOf({ path: track.sourcePath || track.relativePath, name: track.fileName, size: track.fileSize, lastModified: track.lastModified }), track]));
  const seen = new Set(existing.keys());
  const fresh = [];
  let duplicateCount = 0;
  try {
    for (const item of candidates) {
      const fileDetails = item.file ?? item;
      const identity = identityOf({ path: item.sourcePath || item.relativePath, name: fileDetails.name, size: fileDetails.size, lastModified: fileDetails.lastModified });
      if (!seen.has(identity)) {
        seen.add(identity);
        fresh.push(item);
        continue;
      }
      duplicateCount += 1;
      const duplicate = existing.get(identity);
      if (!duplicate) continue;
      if (item.sourceFileHandle) duplicate.sourceFileHandle = item.sourceFileHandle;
      if (item.djBase) {
        duplicate.djBasePath ||= item.djBase.path;
        if (!item.djBase.preview && duplicate.djPreview) { duplicate.djPreview = false; duplicate.hiddenInList = false; }
      }
      if (item.sourceRootHandle || item.sourcePath) {
        if (item.sourceRootHandle) duplicate.sourceRootHandle = item.sourceRootHandle;
        if (item.sourcePath) duplicate.sourcePath = item.sourcePath;
        if (item.token) duplicate.importToken = item.token;
        duplicate.relativePath = item.relativePath || fileDetails.name;
        duplicate.sourceRemoved = false;
      }
      if (desktopShell && item.token && item.sourcePath && (duplicate.linkedMedia || !hasTrackMedia(duplicate.id))) {
        duplicate.linkedMedia = true;
        duplicate.mediaMissing = false;
        mediaFileIds.add(duplicate.id);
      } else if (!hasTrackMedia(duplicate.id)) {
        const file = item.file ?? await item.loadFile?.();
        if (file) {
          cacheTrackMedia(duplicate.id, file);
          duplicate.mediaMissing = false;
          await persistRecord("media", { id: duplicate.id, file });
        }
      }
      await saveTrack(duplicate);
    }
    if (!fresh.length) {
      render();
      toast(duplicateCount ? "Файлы уже были в библиотеке; пути к исходной папке обновлены." : "Эти файлы уже находятся в библиотеке.");
      return;
    }
    if (duplicateCount) toast("Пропущено повторов: " + duplicateCount + ".", "warning");
    let imported = 0;
    let processed = 0;
    let nextTrackIndex = 0;
    const importedTracks = Array(fresh.length).fill(null);
    const settledTracks = Array(fresh.length).fill(false);
    const failures = [];
    setModelStatus("Импортирую " + fresh.length + " файлов");
    elements.dropZone.classList.add("is-importing");
    renderWorkflow();
    const publishSettledTracks = () => {
      while (nextTrackIndex < fresh.length && settledTracks[nextTrackIndex]) {
        if (importedTracks[nextTrackIndex]) tracks.push(importedTracks[nextTrackIndex]);
        nextTrackIndex += 1;
      }
    };
    // files from disk with a path (desktop app) are only linked: just their tag is read, so thousands of tracks are added in seconds
    const isLinked = (item) => Boolean(desktopShell && item.token && item.sourcePath);
    const importConcurrency = Math.min(fresh.every(isLinked) ? 8 : fresh.some((item) => typeof item.loadFile === "function") ? 1 : 4, fresh.length);
    let lastImportRender = 0;
    await runConcurrentQueue(fresh, importConcurrency, async (item, index) => {
      const originalName = item.file?.name ?? item.name ?? "аудиофайл";
      try {
        const linked = isLinked(item);
        const file = item.file ?? (linked ? desktopAudioTagSource(item) : await item.loadFile?.());
        if (!file) throw new Error("Не удалось получить доступ к исходному файлу.");
        const id = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + Math.random().toString(16).slice(2);
        const tags = await readMp3Tags(file);
        const metadata = mergeTrackMetadata(file.name, tags);
        const track = {
          id, fileName: file.name, relativePath: item.relativePath || file.name, fileSize: file.size,
          sourceFileHandle: item.sourceFileHandle ?? null, sourceTags: tags,
          sourceRootHandle: item.sourceRootHandle ?? null, sourcePath: item.sourcePath || "", importToken: item.token || "",
          lastModified: file.lastModified || 0, fileType: file.type || "application/octet-stream",
          title: metadata.title, artist: metadata.artist, album: metadata.album, year: metadata.year,
          genre: "", genreOrigin: "", genreVerified: false, // a genre written in the file's tag is often wrong, so it never becomes the track's genre
          bpm: metadata.bpm, key: metadata.key, camelot: metadata.camelot, duration: null,
          energy: null, energyLabel: "", waveform: [], genreResult: null, analysisStatus: "unscanned",
          analysisError: "", analysisTasks: {}, metadataEdited: false, mediaMissing: false, importedAt: Date.now(),
          isAcapella: isAcapellaName(file.name + " " + (metadata.title || ""))
        };
        if (item.djBase) applyDjBaseEntry(track, item.djBase);
        if (linked) {
          track.linkedMedia = true;
          mediaFileIds.add(id);
          await saveTrack(track);
        } else {
          cacheTrackMedia(id, file);
          await Promise.all([persistRecord("media", { id, file }), saveTrack(track)]);
        }
        importedTracks[index] = track;
        imported += 1;
      } catch (error) {
        failures.push(originalName + ": " + error.message);
      } finally {
        settledTracks[index] = true;
        processed += 1;
        publishSettledTracks();
        setModelStatus("Импорт " + processed + " / " + fresh.length);
        // the whole list is redrawn at most twice a second: redrawing it every few tracks made a big import crawl
        if (processed === fresh.length || performance.now() - lastImportRender > 500) {
          lastImportRender = performance.now();
          if (!selectedId && tracks.length) selectedId = tracks[0].id;
          render();
        }
      }
    });
    if (!selectedId && tracks.length) selectedId = tracks[0].id;
    const fromDjBase = fresh.every((item) => item.djBase);
    if (imported && !fromDjBase) {
      closeFolderView();
      activeFilter = "all";
      searchText = "";
      elements.search.value = "";
    }
    queueProgress = { completed: 0, total: 0, currentTrackId: null, currentLabel: "" };
    setModelStatus("Аудио остаётся на этом устройстве");
    if (imported && !fresh.every((item) => item.djBase?.preview)) toast("Добавлено " + imported + (imported === 1 ? " трек. Анализ запускается вручную." : " треков. Анализ запускается вручную."));
    if (failures.length) console.error("[import] failures", failures);
    if (failures.length) toast("Не удалось добавить " + failures.length + " файлов. " + failures.slice(0, 3).join(" · "), "error");
  } finally {
    trackImportInProgress = false;
    elements.dropZone.classList.remove("is-importing");
    render();
    queueVisibleTrackWaveforms();
    // Only the visible rows get a wave now; the rest are built when the list rests on them (decoding every file at once froze scrolling).
  }
}

async function importDesktopAudio(selectFolder = false) {
  const api = window.pywebview?.api;
  const picker = selectFolder ? api?.choose_audio_folder : api?.choose_audio_files;
  if (!desktopShell || typeof picker !== "function") return false;
  let entries = [];
  try {
    entries = await picker.call(api);
    if (!entries?.length) {
      if (selectFolder) toast("В выбранной папке не найдено аудиофайлов.", "warning");
      return true;
    }
    const candidates = entries.map((entry) => ({
      name: entry.name,
      size: Number(entry.size),
      lastModified: Number(entry.lastModified) || 0,
      type: entry.type || "application/octet-stream",
      relativePath: entry.relativePath || entry.name,
      sourcePath: entry.sourcePath || "",
      token: entry.token,
      loadFile: () => fetchDesktopAudioFile(entry)
    }));
    await ingestFiles(candidates);
    return true;
  } catch (error) {
    toast("Не удалось импортировать выбранные файлы: " + error.message, "error");
    return true;
  }
  // Import tokens stay valid for the session: waveforms are built from the file on disk through them.
}

function chooseAudioFiles() {
  if (desktopShell && typeof window.pywebview?.api?.choose_audio_files === "function") {
    void importDesktopAudio(false);
    return;
  }
  elements.fileInput.click();
}

async function folderEntries(directoryHandle, prefix = "", sourceRootHandle = directoryHandle) {
  const items = [];
  for await (const entry of directoryHandle.values()) {
    if (entry.kind === "file") {
      try {
        items.push({ file: await entry.getFile(), relativePath: prefix + entry.name, sourceRootHandle, sourceFileHandle: entry });
      } catch {
        continue;
      }
    } else if (entry.kind === "directory") {
      items.push(...await folderEntries(entry, prefix + entry.name + "/", sourceRootHandle));
    }
  }
  return items;
}

async function importDirectory() {
  if (await importDesktopAudio(true)) return;
  if (typeof window.showDirectoryPicker !== "function") {
    elements.folderInput.click();
    return;
  }
  try {
    const directory = await window.showDirectoryPicker({ mode: "read" });
    await ingestFiles(await folderEntries(directory));
  } catch (error) {
    if (error.name !== "AbortError") toast("Не удалось прочитать папку: " + error.message, "error");
  }
}

const djBaseConfigured = () => Boolean(djBase.path);

// Where "Export to the database" writes: the folder picked with "Choose folder" when there is one, otherwise the DJ database folder
// from the settings (written through the local server), so the same folder is not chosen twice.
let djBaseExportHandle = null;
function exportDirectory() {
  if (libraryDirectory) return libraryDirectory;
  if (!djBase.path) return null;
  if (djBaseExportHandle?.basePath !== djBase.path) djBaseExportHandle = djBaseFolderHandle(djBase.path);
  return djBaseExportHandle;
}

const EXPORT_HINT_CLOSED_KEY = "oa-export-hint-closed";
function exportHintClosed() {
  try { return localStorage.getItem(EXPORT_HINT_CLOSED_KEY) === "1"; } catch { return false; }
}

async function requestLibraryWriteAccess() {
  if (!libraryDirectory) return false;
  if (libraryDirectoryAccess === "granted") return true;
  try {
    libraryDirectoryAccess = typeof libraryDirectory.requestPermission === "function"
      ? await libraryDirectory.requestPermission({ mode: "readwrite" })
      : "granted";
  } catch {
    libraryDirectoryAccess = "denied";
  }
  return libraryDirectoryAccess === "granted";
}

function applyDjBaseIndex(result) {
  djBase.path = result.path;
  djBase.directories = result.directories ?? [];
  djBase.files = result.files ?? [];
  djBase.byPath = new Map(djBase.files.map((entry) => [entry.path, entry]));
  djBase.indexedAt = result.indexedAt || 0;
  libraryFolders = foldersFromIndex(djBase.directories);
}

function updateDjBaseStatus() {
  const status = byId("dj-base-status");
  if (!status) return;
  status.textContent = djBase.busy ? "читаю базу…"
    : djBase.error ? "ошибка"
      : djBase.path ? djBase.files.length + " файлов · " + libraryFolders.length + " папок" // one whole phrase, so it is translated as one
        : "путь не указан";
  const input = byId("dj-base-path");
  if (input && document.activeElement !== input) input.value = djBase.path;
  byId("dj-base-rescan").disabled = !djBase.path || djBase.busy;
  byId("dj-base-clear").disabled = !djBase.path || djBase.busy;
}

// Opens the base: the saved index is brought up to date (only new or changed files are read), the genre folders appear at once.
async function loadDjBase({ force = false, showResult = false } = {}) {
  if (djBase.busy) return false;
  djBase.busy = true;
  djBase.error = "";
  updateDjBaseStatus();
  try {
    const state = await readDjBaseState();
    if (!state.path) {
      djBase.path = "";
      return false;
    }
    djBase.path = state.path;
    const result = await scanDjBase(force);
    applyDjBaseIndex(result);
    if (showResult) toast("База загружена: файлов " + result.files.length + " (новых " + result.added + ", изменённых " + result.updated + ", удалённых " + result.removed + ").");
    return true;
  } catch (error) {
    djBase.error = error.message;
    libraryFolders = [];
    if (showResult) toast("Не удалось прочитать базу диджея: " + error.message, "error");
    return false;
  } finally {
    djBase.busy = false;
    updateDjBaseStatus();
    render();
  }
}

async function applyDjBasePath(path) {
  try {
    if (activeFilter.startsWith("genre:") || activeFilter.startsWith("family:") || activeFilter === "genres") { activeFilter = "all"; closeFolderView(); }
    const state = await setDjBasePath(path);
    djBase = { ...djBase, path: state.path, directories: [], files: [], byPath: new Map(), indexedAt: 0 };
    libraryFolders = [];
    librarySetCache = { key: "", items: [] };
    if (!state.path) {
      toast("Путь к базе сброшен. Файлы на диске не затронуты.");
      updateDjBaseStatus();
      render();
      return;
    }
    await loadDjBase({ force: true, showResult: true });
  } catch (error) {
    toast("Не удалось указать папку: " + error.message, "error");
  }
}

async function refreshLibraryFolders({ requestPermission = false, showResult = false } = {}) {
  if (djBaseConfigured()) {
    if (requestPermission) {
      // writing files, converting from the base, ... still needs the browser's permission for a real folder
      if (!libraryDirectory) {
        if (showResult) toast("Для записи файлов выбери папку базы в настройках (блок «Экспорт в базу»).", "warning");
        return false;
      }
      if (!await requestLibraryWriteAccess()) {
        if (showResult) toast("Разреши доступ к папке библиотеки, чтобы прочитать жанровые каталоги.", "warning");
        return false;
      }
    }
    return loadDjBase({ showResult });
  }
  if (!libraryDirectory) return false;
  try {
    const permission = requestPermission && typeof libraryDirectory.requestPermission === "function"
      ? await libraryDirectory.requestPermission({ mode: "readwrite" })
      : libraryDirectoryAccess === "granted"
        ? "granted"
        : await libraryDirectory.queryPermission?.({ mode: "readwrite" }) ?? "granted";
    libraryDirectoryAccess = permission;
    if (permission !== "granted") {
      libraryFolders = [];
      render();
      if (showResult) toast("Разреши доступ к папке библиотеки, чтобы прочитать жанровые каталоги.", "warning");
      return false;
    }
    libraryFolders = await discoverGenreFolders(libraryDirectory);
    render();
    if (showResult) toast("Найдено жанровых папок: " + libraryFolders.length + ".");
    return true;
  } catch (error) {
    libraryDirectoryAccess = "denied";
    libraryFolders = [];
    render();
    if (showResult) toast("Не удалось прочитать папки библиотеки: " + error.message, "error");
    return false;
  }
}

async function chooseLibraryDirectory() {
  if (desktopShell) {
    try {
      const path = await window.pywebview.api.choose_output_folder();
      if (!path) return;
      libraryDirectory = null;
      await applyDjBasePath(path);
    } catch (error) { toast("Не удалось выбрать папку: " + error.message, "error"); }
    return;
  }
  if (typeof window.showDirectoryPicker !== "function") {
    toast("Выбор папки назначения доступен в актуальных Chrome и Edge.", "warning");
    return;
  }
  try {
    const directory = await window.showDirectoryPicker({ mode: "readwrite" });
    libraryDirectory = directory;
    libraryDirectoryAccess = "granted";
    libraryFolders = [];
    if (activeFilter.startsWith("genre:")) activeFilter = "all";
    render();
    let persistenceError = null;
    try {
      await persistRecord("settings", { id: "dj-library-directory", handle: directory });
    } catch (error) {
      persistenceError = error;
    }
    await refreshLibraryFolders({ showResult: true });
    if (persistenceError) toast("Папка выбрана, но настройку не удалось сохранить: " + persistenceError.message, "warning");
  } catch (error) {
    if (error.name !== "AbortError") toast("Не удалось выбрать папку: " + error.message, "error");
  }
}

async function initialize() {

  try {
    database = await openLibraryStore(desktopShell);
    const [savedTracks, savedMediaIds, savedPlaylists, savedDirectory] = await Promise.all([
      readRecords(database, "tracks"), readRecordKeys(database, "media"), readRecords(database, "playlists"),
      readRecord(database, "settings", "dj-library-directory")
    ]);
    mediaFileIds = new Set(savedMediaIds);
    for (const track of savedTracks) if (track.linkedMedia && desktopShell) mediaFileIds.add(track.id);
    mediaFiles = new Map();
    mediaCacheBytes = 0;
    const recoveredTracks = [];
    tracks = savedTracks.map((track) => {
      const normalized = {
        ...track, waveform: track.waveform ?? [], waveformBands: track.waveformBands ?? [],
        analysisTasks: track.analysisTasks ?? (track.dspAnalyzedAt ? { bpm: "done", key: "done", energy: "done" } : {}),
        analysisStatus: track.analysisStatus ?? "unscanned"
      };
      const recovered = recoverInterruptedAnalysis(normalized);
      if (recovered !== normalized) recoveredTracks.push(recovered);
      return recovered;
    });
    for (const track of tracks) if (canonicalizeTrackGenres(track)) recoveredTracks.push(track);
    if (recoveredTracks.length) await Promise.all(recoveredTracks.map(saveTrack));
    playlists = savedPlaylists.map((playlist) => ({ ...playlist, trackIds: playlist.trackIds ?? [] }));
    libraryDirectory = savedDirectory?.handle ?? null;
    selectedId = tracks[0]?.id ?? null;
  } catch (error) {
    toast("Постоянное хранилище недоступно. Эта сессия всё ещё работает: " + error.message, "warning");
  }
  void loadDjBase();

  try {
    await loadGenreLearningExamples();
    await backfillManualGenreExamples();
  } catch {
    elements.genreLearningStatus.textContent = "Локальная память жанров пока недоступна";
  }
  render();
  if (libraryDirectory) void refreshLibraryFolders();
}

function updateTrackAnalysisProgress(track, value, label, state = "active", ceiling = 99) {
  const normalized = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  const bounded = state === "done" ? normalized : Math.min(normalized, Math.max(0, Math.min(99, ceiling)));
  const progress = monotonicProgress(track.analysisProgress, bounded, state);
  track.analysisProgress = { value: progress, label: String(label || "Анализ"), state };
  const progressRow = trackProgressElements.get(track.id);
  const bar = progressRow?.querySelector(".track-analysis-progress");
  if (!bar) return;
  progressRow.dataset.progressState = state;
  bar.value = progress;
  bar.title = track.analysisProgress.label;
  bar.setAttribute("aria-label", "Прогресс анализа " + (track.title || track.fileName) + " · " + progress + "% · " + track.analysisProgress.label);
  const progressLabel = progressRow.querySelector(".track-progress-label");
  const progressPercent = progressRow.querySelector(".track-progress-percent");
  if (progressLabel) progressLabel.textContent = track.analysisProgress.label;
  if (progressPercent) progressPercent.textContent = progress + "%";
}

function reportModelProgress(event, track = null, ceiling = 95) {
  if (event.status === "runtime" && event.provider) {
    lastGenreExecutionProvider = event.provider;
    syncComputeThreads();
  }
  if (track) {
    const fraction = event.status === "segment"
      ? .2 + .8 * Math.max(0, Math.min(1, Number(event.current) / Math.max(1, Number(event.total))))
      : event.status === "model" ? .05 + .15 * Math.max(0, Math.min(1, Number(event.progress) / 100)) : .04;
    const label = event.status === "segment"
      ? "Жанр · фрагмент " + event.current + " из " + event.total
      : event.message || (event.status === "model" ? "Загрузка локальной модели жанров" : "Подготовка модели жанров");
    updateTrackAnalysisProgress(track, progressForTask(track.activeTaskIndex, track.activeTaskCount, fraction, ceiling), label, "active", ceiling);
  }
  if (event.status === "runtime") {
    setModelStatus(event.message || "Запускаю модель на устройстве", "loading");
    if (!track || queueProgress.currentTrackId === track.id) queueProgress.currentLabel = event.message || "Запускаю модель";
  } else if (event.status === "model") {
    const progress = Number.isFinite(event.progress) ? " · " + event.progress + "%" : "";
    setModelStatus("Модель на устройстве" + progress, "loading");
    if (!track || queueProgress.currentTrackId === track.id) queueProgress.currentLabel = "Жанр · модель" + progress;
  } else if (event.status === "segment") {
    setModelStatus("Сверяю фрагмент " + event.current + " из " + event.total, "loading");
    if (!track || queueProgress.currentTrackId === track.id) queueProgress.currentLabel = "Жанр · фрагмент " + event.current + " из " + event.total;
  }
  renderWorkflow();
}

async function setTrackAcapella(track, value) {
  if (!track || Boolean(track.isAcapella) === value) return;
  track.isAcapella = value;
  await saveTrack(track);
}

async function setTrackGenre(track, genre, secondary = track?.genreSecondary ?? "") {
  if (!track) return;
  holdTrackOrder();
  const changed = track.genre !== (genre || "") || track.genreSecondary !== (genre && secondary !== genre ? secondary : "");
  track.genre = genre || "";
  track.genreSecondary = track.genre && secondary !== track.genre ? secondary : "";
  track.genreOrigin = genre ? changed ? "manual" : track.genreOrigin === "manual" ? "manual" : "accepted" : "";
  track.genreVerified = Boolean(genre);
  track.genreMemoryConfirmed = Boolean(genre) && (autoSaveGenreMemory || (!changed && track.genreMemoryConfirmed === true));
  if (changed) track.hybridResult = null;
  track.analysisTasks ??= {};
  track.analysisTasks.genre = genre ? "done" : "pending";
  if (genre) track.analysisStatus = "ready";
  else if (track.dspAnalyzedAt) track.analysisStatus = "review";
  await saveTrack(track);
  if (track.genreOrigin === "manual") await saveManualGenreFeedback(track);
  render();
}

function openBulkGenreDialog() {
  const selected = tracks.filter((track) => selectedForSet.has(track.id));
  if (!selected.length) return;
  if (typeof elements.bulkGenreDialog.showModal !== "function") {
    toast("Этот браузер не поддерживает окно групповой разметки.", "warning");
    return;
  }
  const countLabel = selected.length === 1 ? "1 отмеченный трек" : selected.length < 5
    ? selected.length + " отмеченных трека" : selected.length + " отмеченных треков";
  elements.bulkGenreSummary.textContent = countLabel + " получат одну жанровую пару. Выбранные имена треков не меняются.";
  const primary = elements.bulkGenreDialog.querySelector('[data-genre-select="primary"]');
  const secondary = elements.bulkGenreDialog.querySelector('[data-genre-select="secondary"]');
  primary.value = "";
  secondary.value = "";
  renderGenrePicker("primary", "", "Выбери жанр", elements.bulkGenreDialog, "bulk", true);
  renderGenrePicker("secondary", "", "Без поджанра", elements.bulkGenreDialog, "bulk", false);
  elements.bulkGenreApply.disabled = true;
  elements.bulkGenreDialog.showModal();
}

async function applyBulkGenreSelection() {
  const selected = tracks.filter((track) => selectedForSet.has(track.id));
  const primary = elements.bulkGenreDialog.querySelector('[data-genre-select="primary"]')?.value || "";
  const secondary = elements.bulkGenreDialog.querySelector('[data-genre-select="secondary"]')?.value || "";
  if (!selected.length || !primary) return;
  const { updatedCount, examples } = applyGenrePairToTracks(selected, primary, secondary);
  for (const track of selected) track.genreMemoryConfirmed = autoSaveGenreMemory;
  await Promise.all(selected.map(saveTrack));
  let savedExamples = 0;
  if (examples.length && autoSaveGenreMemory) {
    try {
      await storeGenreLearningExamples(examples);
      savedExamples = examples.length;
    } catch (error) {
      toast("Жанры назначены, но локальные примеры не сохранились: " + error.message, "warning");
    }
  }
  elements.bulkGenreDialog.close();
  render();
  const pendingProfiles = selected.filter((track) => track.genreOrigin === "manual" && !buildGenreLearningExample(track, "corrected")).length;
  const memoryNote = autoSaveGenreMemory
    ? (savedExamples ? " В локальную память добавлено ручных примеров: " + savedExamples + "." : "")
      + (pendingProfiles ? " Ещё " + pendingProfiles + " добавятся после локального анализа аудиопрофиля." : "")
    : " Автосохранение выключено: нажми «Подтвердить жанры», чтобы добавить эти метки в память.";
  toast("Жанр «" + primary + (secondary ? " / " + secondary : "") + "» назначен для " + updatedCount + " треков." + memoryNote);
}

async function confirmSelectedTrackGenres() {
  if (analysisInProgress) return;
  const selected = tracks.filter((track) => selectedForSet.has(track.id));
  const result = confirmGenreTracks(selected);
  if (!result.confirmedCount) {
    toast("Среди отмеченных треков нет заданных итоговых жанров.", "warning");
    return;
  }
  await Promise.all(selected.filter((track) => String(track.genre ?? "").trim()).map(saveTrack));
  let savedExamples = 0;
  let labChanges = null;
  if (result.examples.length) {
    try {
      labChanges = await storeGenreLearningExamples(result.examples, { authorConfirmed: true });
      savedExamples = result.examples.length;
    } catch (error) {
      toast("Метки подтверждены, но не удалось записать их в локальную базу обучения: " + error.message, "warning");
    }
  }
  render();
  const pendingNote = result.pendingCount
    ? " Для " + result.pendingCount + " треков аудиопрофиль будет добавлен после локального анализа."
    : "";
  const skippedNote = result.skippedCount ? " Без жанра пропущено: " + result.skippedCount + "." : "";
  const savedNote = savedExamples ? " В локальную базу сохранено: " + savedExamples + "." : "";
  const labNote = labChanges == null ? "" : " Genre Lab · " + t("Изменено") + " " + labChanges + ".";
  toast("Подтверждено жанров: " + result.confirmedCount + "." + labNote + savedNote + pendingNote + skippedNote);
}

async function useSelectedLocalTrackGenres() {
  if (analysisInProgress) return;
  const selected = tracks.filter((track) => selectedForSet.has(track.id));
  const result = useLocalGenreTracks(selected);
  if (!result.updatedCount) {
    const protectedNote = result.skippedProtectedCount ? " Подтверждённые вручную жанры не менялись." : "";
    toast("Среди отмеченных треков нет доступных локальных прогнозов." + protectedNote, "warning");
    return;
  }
  await Promise.all(result.updatedTracks.map(saveTrack));
  render();
  const noPredictionNote = result.skippedNoPredictionCount ? " Без локального прогноза пропущено: " + result.skippedNoPredictionCount + "." : "";
  const protectedNote = result.skippedProtectedCount ? " Уже подтверждённые жанры не менялись: " + result.skippedProtectedCount + "." : "";
  toast("Локальные прогнозы перенесены в итоговые жанры: " + result.updatedCount + ". Если они верны, нажми «Подтвердить жанры», чтобы сохранить в память." + noPredictionNote + protectedNote);
}

async function saveMetadata() {
  const track = selectedTrack();
  if (!track) return;
  const rawBpm = elements.editBpm.value.trim();
  const bpm = rawBpm ? Number(rawBpm) : null;
  if (rawBpm && (!Number.isFinite(bpm) || bpm < 40 || bpm > 240)) {
    toast("BPM должен быть числом от 40 до 240.", "warning");
    elements.editBpm.focus();
    return;
  }
  track.artist = elements.editArtist.value.trim();
  track.title = elements.editTitle.value.trim() || track.fileName;
  track.bpm = bpm;
  const keyValue = elements.editKey.value.trim();
  const camelot = keyValue.match(/^(1[0-2]|[1-9])\s?([AB])$/i);
  if (camelot) {
    track.camelot = camelot[1] + camelot[2].toUpperCase();
    track.key = track.key || "";
  } else {
    track.key = keyValue;
    track.camelot = "";
  }
  track.album = byId("edit-album").value.trim();
  track.year = byId("edit-year").value.trim().replace(/[^\d]/g, "").slice(0, 4);
  track.label = byId("edit-label").value.trim();
  track.comment = byId("edit-comment").value.trim();
  track.metadataEdited = true;
  track.genreVerified = Boolean(track.genre);
  track.analysisTasks ??= {};
  if (Number.isFinite(bpm)) track.analysisTasks.bpm = "done";
  if (keyValue) track.analysisTasks.key = "done";
  await saveTrack(track);
  render();
  toast("Правки сохранены в локальной библиотеке. Исходный файл не затронут.");
}

function openPlaylistDialog() {
  playlistPreview = selectedForSet.size ? tracks.filter((track) => selectedForSet.has(track.id)) : [];
  elements.playlistName.value = t("Новый сет");
  playlistTransitions = [];
  fillSetBuilderControls();
  elements.savePlaylist.disabled = playlistPreview.length === 0;
  renderPlaylistPreview();
  if (typeof elements.playlistDialog.showModal === "function") elements.playlistDialog.showModal();
  else toast("Этот браузер не поддерживает диалог сборки сетов.", "warning");
}

function setBuilderPool() {
  return selectedForSet.size ? tracks.filter((track) => selectedForSet.has(track.id)) : tracks.filter(listedInView);
}

function fillSetBuilderControls() {
  renderGenrePicker("primary", "", "Любой жанр", elements.playlistDialog, "set", true);
  renderGenrePicker("secondary", "", "Без смены жанра", elements.playlistDialog, "set", true);
  byId("set-arc").innerHTML = Object.entries(TEMPO_ARCS).map(([id, arc]) => '<option value="' + id + '">' + arc.label + "</option>").join("");
  renderKeyWheel(byId("set-keys"));
  byId("set-bpm-min").value = "";
  byId("set-bpm-max").value = "";
  byId("set-source").value = "analysis";
  syncSetMode();
  void refreshSetPool();
}

// Tracks of the DJ library (genre folders on disk): genre = folder, BPM / key / names from tags or the file name.
let librarySetCache = { key: "", items: [] };

async function loadLibrarySetPool(onProgress) {
  if (djBaseConfigured()) {
    if (!djBase.files.length && !djBase.busy) await loadDjBase();
    const listed = new Set(libraryFolders.filter((folder) => folder.fileCount > 0).map((folder) => folder.path));
    const items = djBase.files.filter((entry) => listed.has(entry.folder)).map((entry) => {
      const cleaned = parseCleanName(entry.name, libraryNameDictionary());
      return {
        id: "library:" + entry.path, fromLibrary: true, path: entry.path, fileName: entry.name,
        artist: entry.artist || cleaned.artist, title: entry.title || cleaned.title,
        bpm: Number.isFinite(entry.bpm) ? entry.bpm : null, camelot: entry.camelot || keyToCamelot(entry.key) || "",
        energy: Number.isFinite(entry.energy) ? entry.energy : null, genre: canonicalGenreName(entry.genre)
      };
    });
    onProgress?.(items.length, items.length);
    return items;
  }
  if (!libraryDirectory) return [];
  if (libraryDirectoryAccess !== "granted" && !await refreshLibraryFolders({ requestPermission: true })) return [];
  const cacheKey = libraryFolders.map((folder) => folder.path + ":" + folder.fileCount).join("|");
  if (librarySetCache.key === cacheKey) return librarySetCache.items;
  const files = [];
  for (const folder of libraryFolders.filter((item) => item.fileCount > 0)) {
    try {
      for (const file of (await loadFolderFiles(folder.path)).files) files.push(file);
    } catch {
      // an unreadable folder is skipped, the rest of the library still counts
    }
  }
  const items = [];
  let done = 0;
  await runConcurrentQueue(files, 4, async (file) => {
    let tags = {};
    try {
      tags = /\.mp3$/i.test(file.name) ? await readMp3Tags(await file.handle.getFile()) : {};
    } catch {
      tags = {};
    }
    const cleaned = parseCleanName(file.name, libraryNameDictionary());
    const meta = mergeTrackMetadata(file.name, { ...tags, artist: tags.artist || cleaned.artist, title: tags.title || cleaned.title });
    const genreName = file.folder.split("/").pop().split(" - ")[0];
    items.push({
      id: "library:" + file.folder + "/" + file.name, fromLibrary: true, path: file.folder + "/" + file.name, fileName: file.name,
      artist: meta.artist, title: meta.title, bpm: Number.isFinite(meta.bpm) ? meta.bpm : null,
      camelot: meta.camelot || keyToCamelot(meta.key) || "", energy: null,
      genre: GENRE_BY_NAME.get(genreName.trim().toLowerCase())?.name ?? genreName
    });
    done += 1;
    if (done % 20 === 0 || done === files.length) onProgress?.(done, files.length);
  });
  librarySetCache = { key: cacheKey, items };
  return items;
}

let setPool = [];
let setPoolSeq = 0;
let setPoolPromise = Promise.resolve();

function trackPairKey(track) {
  return (String(track.artist ?? "") + String(track.title ?? "")).normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function refreshSetPool() {
  const source = byId("set-source").value;
  const seq = ++setPoolSeq;
  const status = byId("set-source-status");
  setPoolPromise = (async () => {
    const analysis = source === "library" ? [] : setBuilderPool();
    let library = [];
    if (source !== "analysis") {
      status.textContent = libraryDirectory || djBaseConfigured() ? "Читаю базу диджея…" : "Папка DJ-библиотеки не выбрана.";
      try {
        library = await loadLibrarySetPool((done, total) => { if (seq === setPoolSeq) status.textContent = "Читаю базу диджея: " + done + " из " + total; });
      } catch (error) {
        status.textContent = "Не удалось прочитать базу диджея: " + error.message;
      }
    }
    if (seq !== setPoolSeq) return;
    // A track that is both imported and exported to the library is taken once, from the analysis list (it has energy and verified BPM / key).
    const known = new Set(analysis.map(trackPairKey));
    setPool = [...analysis, ...library.filter((item) => !known.has(trackPairKey(item)))];
    if (source !== "analysis" && library.length) status.textContent = "Всего подходит треков: " + setPool.length + (source === "both" ? " (анализ + база диджея)" : " (из базы диджея)");
    else if (source === "analysis") status.textContent = "";
    const current = byId("set-start").value;
    byId("set-start").innerHTML = '<option value="">Выбрать автоматически</option>' + setPool
      .map((track) => '<option value="' + escapeHtml(track.id) + '">' + escapeHtml([track.artist, track.title].filter(Boolean).join(" — ") || track.fileName) + "</option>").join("");
    if (setPool.some((track) => track.id === current)) byId("set-start").value = current;
  })();
  return setPoolPromise;
}

function syncSetMode() {
  const smart = document.querySelector('input[name="set-mode"]:checked')?.value === "smart";
  byId("set-smart-options").hidden = !smart;
  byId("set-start-field").hidden = !smart;
}

function readSetBuilderOptions() {
  const number = (id) => (byId(id).value === "" ? null : Number(byId(id).value));
  return {
    genreFrom: elements.playlistDialog.querySelector('[data-genre-select="primary"]').value || null,
    genreTo: elements.playlistDialog.querySelector('[data-genre-select="secondary"]').value || null,
    minBpm: number("set-bpm-min"),
    maxBpm: number("set-bpm-max"),
    keys: Array.from(document.querySelectorAll("#set-keys input:checked"), (input) => input.value),
    length: number("set-length") ?? 15,
    arc: byId("set-arc").value,
    sort: "flow",  // manual mode has no automatic order: the tracks come grouped by genre, then the DJ drags them into place
    startTrackId: byId("set-start").value || null
  };
}

function renderPlaylistPreview() {
  if (!playlistPreview.length) {
    elements.playlistPreview.innerHTML = "<p>Не найдено подходящих треков. Проверь запрос или сначала отметь несколько строк.</p>";
    elements.savePlaylist.disabled = true;
    return;
  }
  const quality = { good: "● плавно", ok: "● допустимо", hard: "● жёсткий переход" };
  const rows = playlistPreview.map((track, index) => {
    const step = playlistTransitions[index - 1];
    return '<div class="preview-track" draggable="true" data-preview-index="' + index + '"' + (step ? ' title="' + quality[step.quality] + (step.tempoPercent != null ? ", темп " + step.tempoPercent + "%" : "") + '"' : "")
      + '><i class="preview-grip" aria-hidden="true"></i><span>' + String(index + 1).padStart(2, "0")
      + "</span><strong>" + escapeHtml([track.artist, track.title].filter(Boolean).join(" — ") || track.fileName)
      + "</strong><small>" + [track.genre, track.camelot, Number.isFinite(track.bpm) ? Math.round(track.bpm) + " BPM" : null].filter(Boolean).map(escapeHtml).join(" · ")
      + (step ? " " + (step.quality === "good" ? "🟢" : step.quality === "ok" ? "🟡" : "🔴") : "") + "</small></div>";
  }).join("");
  elements.playlistPreview.innerHTML = '<p class="preview-hint">Перетаскивай треки мышью, чтобы расставить их в нужном порядке.</p>' + rows;
  elements.savePlaylist.disabled = false;
}

// The order of the set is the DJ's: a track is dragged to its place, and the transition marks are rated again for the new order
function initPlaylistReorder() {
  const host = elements.playlistPreview;
  let from = -1;
  host.addEventListener("dragstart", (event) => {
    const row = event.target.closest?.("[data-preview-index]");
    if (!row) return;
    from = Number(row.dataset.previewIndex);
    row.classList.add("is-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(from));
  });
  host.addEventListener("dragover", (event) => {
    const row = event.target.closest?.("[data-preview-index]");
    if (from < 0 || !row) return;
    event.preventDefault();
    host.querySelectorAll(".is-drop-before, .is-drop-after").forEach((item) => item.classList.remove("is-drop-before", "is-drop-after"));
    const box = row.getBoundingClientRect();
    row.classList.add(event.clientY < box.top + box.height / 2 ? "is-drop-before" : "is-drop-after");
  });
  host.addEventListener("drop", (event) => {
    const row = event.target.closest?.("[data-preview-index]");
    if (from < 0 || !row) return;
    event.preventDefault();
    const box = row.getBoundingClientRect();
    let to = Number(row.dataset.previewIndex) + (event.clientY < box.top + box.height / 2 ? 0 : 1);
    const [moved] = playlistPreview.splice(from, 1);
    if (to > from) to -= 1;
    playlistPreview.splice(to, 0, moved);
    playlistTransitions = playlistPreview.slice(1).map((track, index) => rateTransition(playlistPreview[index], track));
    from = -1;
    renderPlaylistPreview();
  });
  host.addEventListener("dragend", () => {
    from = -1;
    host.querySelectorAll(".is-dragging, .is-drop-before, .is-drop-after").forEach((item) => item.classList.remove("is-dragging", "is-drop-before", "is-drop-after"));
  });
}

async function buildPlaylist() {
  await setPoolPromise;
  const options = readSetBuilderOptions();
  const smart = document.querySelector('input[name="set-mode"]:checked')?.value === "smart";
  const result = smart ? buildSmartSet(setPool, options) : buildManualSet(setPool, options);
  playlistPreview = result.tracks;
  playlistTransitions = result.transitions;
  renderPlaylistPreview();
  if (playlistPreview.length) toast("Нашёл " + playlistPreview.length + (playlistPreview.length === 1 ? " трек для сета." : " треков для сета."));
}

function downloadTextFile(name, contents, type = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let authorCounts = null;
function renderTrainingDashboard() {
  const personal = manualGenreExamples();
  const own = evaluateGenreCorrections(personal, getGenreFamily);
  const rows = own.byGenre.map(item => [item.label, item.total, false]);
  for (const [label, count] of Object.entries(authorCounts || {})) rows.push([label, count, true]);
  byId("stats-own").textContent = personal.length;
  byId("stats-vectors").textContent = personal.filter(x => x.embedding?.length === 512).length;
  byId("stats-author").textContent = authorCounts ? Object.values(authorCounts).reduce((a,b) => a+b, 0) : "—";
  const compare = byId("genre-comparisons");
  compare.replaceChildren();
  for (const offline of [true, false]) {
    const report = evaluateGenreCorrections(personal.filter(x => Boolean(x.votes?.offline) === offline), getGenreFamily);
    if (!offline && !report.sampleSize) continue;
    const percent = n => n == null ? "—" : n + "%";
    const metrics = document.createElement("dl");
    metrics.className = "evaluation-metrics";
    for (const [key, value] of [[offline ? "O.A. Engine" : "CLAP", report.sampleSize],
      ["Совпал жанр или поджанр", percent(report.exactPercent)], ["Совпало семейство", percent(report.familyPercent)]]) {
      const cell = document.createElement("div");
      const term = document.createElement("dt"), num = document.createElement("dd");
      term.textContent = t(key); num.textContent = value;
      cell.append(term, num); metrics.append(cell);
    }
    compare.append(metrics);
  }
  const target = byId("genre-distribution");
  target.replaceChildren();
  byId("genre-distribution-title").textContent = t("Жанры") + " · " +
    new Set([...personal.map(x => x.primary), ...Object.keys(authorCounts || {})]).size;
  rows.sort((a,b) => Number(a[2])-Number(b[2]) || b[1]-a[1]);
  const max = Math.max(1,...rows.map(row => row[1]));
  const fragment = document.createDocumentFragment();
  for (const [label, count, author] of rows) {
    const row = document.createElement("div");
    const title = document.createElement("span"), bar = document.createElement("i");
    const origin = document.createElement("small"), number = document.createElement("b");
    title.textContent = label;
    origin.textContent = t(author ? "Модель автора" : "Мои примеры");
    bar.style.setProperty("--amount", (100*count/max)+"%");
    row.classList.toggle("author-row", author);
    number.textContent = count;
    row.append(title, origin, bar, number); fragment.append(row);
  }
  target.append(fragment);
}

let authorStatusRequest = 0;
async function refreshAuthorStatus() {
  const request = ++authorStatusRequest;
  const response = await fetch("/api/genre-offline/status", { cache: "no-store" });
  const info = response.ok ? await response.json() : {};
  if (request !== authorStatusRequest) return;
  byId("author-pack-unload").hidden = !info.installed;
  const ready = info.ready;
  authorCounts = ready ? info.counts : null;
  renderTrainingDashboard();
  elements.authorPackStatus.textContent = t(ready ? "Модель подключена и не входит в экспорт." : "Модель автора не подключена.");
}

let authorDraft = "";
let authorRequest = 0;
function resetAuthorLab() {
  ++authorRequest;
  authorDraft = "";
  const row = byId("author-lab");
  row.hidden = true;
  row.style.display = "none";
  byId("author-lab-count").textContent = "";
  byId("author-prepare").disabled = true;
  byId("author-publish").disabled = true;
}

async function authorLabAction(action) {
  const row = byId("author-lab");
  const note = byId("author-lab-count");
  const prepare = byId("author-prepare");
  const publish = byId("author-publish");
  const status = byId("genre-transfer-status");
  if (action === "status") resetAuthorLab();
  else if (row.hidden) return;
  if (action === "publish" && (!authorDraft || !window.confirm(t("Опубликовать модель для пользователей с доступом?")))) return;
  const request = ++authorRequest;
  prepare.disabled = publish.disabled = true;
  if (action !== "status") {
    status.textContent = action === "prepare" ? t("Обучение модели…") : t("Публикация модели…");
  }
  try {
    const result = await exchangeGenreDatabase("author-" + action, { digest: authorDraft });
    if (request !== authorRequest) return;
    authorDraft = "";
    if (action === "status") {
      if (!Number.isSafeInteger(result?.total) || !Number.isSafeInteger(result?.pending)) return;
      row.hidden = false;
      row.style.display = "";
      note.textContent = t("Примеров") + " · " + result.total + " · " + t("Без аудиопрофиля") + " · " + result.pending;
    } else if (action === "prepare") {
      authorDraft = result.digest;
      note.textContent = t("Жанров") + " · " + result.styles + " · " + t("Примеров") + " · " + result.training;
      status.textContent = t("Модель подготовлена локально. На сервер ничего не отправлено.");
    } else {
      status.textContent = t("Модель опубликована") + " · " + result.version.slice(0, 12);
    }
  } catch (error) {
    if (request !== authorRequest) return;
    resetAuthorLab();
    if (action !== "status") status.textContent = error.message;
  } finally {
    if (request === authorRequest && !row.hidden) {
      prepare.disabled = false;
      publish.disabled = !authorDraft;
    }
  }
}

function openLocalDataDialog() {
  void authorLabAction("status");
  byId("author-pack-unload").hidden = true;
  byId("genre-transfer-status").textContent = "";
  byId("export-genre-database").disabled = !genreLearningExamples.length;
  authorCounts = null;
  renderTrainingDashboard();
  elements.localDataDialog.showModal();
  void refreshAuthorStatus().catch(() => {});
}

async function transferGenres(action, file) {
  const status = byId("genre-transfer-status");
  const buttons = elements.localDataDialog.querySelectorAll('button[type="button"]');
  buttons.forEach(button => { button.disabled = true; });
  status.textContent = t("Подождите…");
  try {
    if (action === "unload") {
      await unloadAuthorPack();
      ++authorStatusRequest;
      authorCounts = null;
      byId("author-pack-unload").hidden = true;
      renderTrainingDashboard();
      elements.authorPackStatus.textContent = t("Модель автора не подключена.");
      status.textContent = t("Модель и данные автора удалены с устройства. Ваши примеры сохранены.");
    } else if (action === "author") {
      await installAuthorPack();
      await refreshAuthorStatus();
      status.textContent = t("Модель автора загружена в программу.");
    } else if (action === "export") {
      const result = await exchangeGenreDatabase("export");
      status.textContent = t("Файл сохранён") + " · " + result.path;
    } else {
      if (!file || file.size > 100 * 1024 * 1024) throw new Error(t("Выберите файл личного обучения."));
      const doc = JSON.parse(await file.text());
      if (doc?.model || doc?.training || doc?.genreDatabase || !Array.isArray(doc?.examples)) throw new Error(t("Выберите файл личного обучения."));
      const result = await exchangeGenreDatabase("import", doc);
      await loadGenreLearningExamples();
      renderTrainingDashboard();
      status.textContent = t("Добавлено примеров") + " · " + result.changed;
    }
  } catch (error) {
    status.textContent = error instanceof SyntaxError ? t("Выберите файл личного обучения.") : error.message;
  } finally {
    buttons.forEach(button => { button.disabled = false; });
    byId('author-publish').disabled = !authorDraft;
    byId("export-genre-database").disabled = !genreLearningExamples.length;
  }
}

async function savePlaylist() {
  if (!playlistPreview.length || elements.savePlaylist.disabled) return;
  const preview = playlistPreview.slice();
  const playlist = {
    id: globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + Math.random().toString(16).slice(2),
    name: elements.playlistName.value.trim() || "Новый сет",
    trackIds: playlistPreview.filter((track) => !track.fromLibrary).map((track) => track.id),
    // tracks taken from the DJ library folders are not in the analysis list: kept by path for the playlist file
    libraryEntries: playlistPreview.filter((track) => track.fromLibrary).map(({ path, artist, title, bpm, camelot, genre }) => ({ path, artist, title, bpm, camelot, genre })),
    createdAt: Date.now()
  };
  elements.savePlaylist.disabled = true;
  try {
    if (!database) throw new Error("Library unavailable");
    await writeRecord(database, "playlists", playlist);
    playlists.push(playlist);
    elements.playlistDialog.close();
    selectedForSet.clear();
    activeFilter = "playlist:" + playlist.id;
    render();
  } catch (error) {
    toast("Не удалось сохранить сет: " + error.message, "error");
    return;
  } finally {
    elements.savePlaylist.disabled = false;
  }
  try {
    const m3u = buildM3u8(preview, track => track.sourcePath || track.path || track.relativePath || track.fileName);
    const name = makeCleanFolderName(playlist.name);
    if (desktopShell) {
      const path = await window.pywebview.api.save_macos_playlist(name, m3u);
      toast("M3U8 · " + path);
    } else {
      downloadTextFile(name + ".m3u8", m3u, "audio/x-mpegurl;charset=utf-8");
      toast("Сет сохранён локально и скачан как M3U8-плейлист.");
    }
  } catch (error) { toast("Сет сохранён, но M3U8 не записан: " + error.message, "warning"); }
}

async function blobsHaveSameContents(expected, actual) {
  if (expected.size !== actual.size) return false;
  const chunkSize = 1024 * 1024;
  for (let offset = 0; offset < expected.size; offset += chunkSize) {
    const [expectedChunk, actualChunk] = await Promise.all([
      expected.slice(offset, offset + chunkSize).arrayBuffer(),
      actual.slice(offset, offset + chunkSize).arrayBuffer()
    ]);
    const expectedBytes = new Uint8Array(expectedChunk);
    const actualBytes = new Uint8Array(actualChunk);
    if (expectedBytes.length !== actualBytes.length) return false;
    for (let index = 0; index < expectedBytes.length; index += 1) {
      if (expectedBytes[index] !== actualBytes[index]) return false;
    }
  }
  return true;
}

async function writeFile(directory, fileName, blob, verifyContents = false) {
  const handle = await directory.getFileHandle(fileName, { create: true });
  const writer = await handle.createWritable();
  await writer.write(blob);
  await writer.close();
  const writtenFile = await handle.getFile();
  if (writtenFile.size !== blob.size) throw new Error("Проверка размера файла «" + fileName + "» не прошла.");
  if (verifyContents && !await blobsHaveSameContents(blob, writtenFile)) {
    throw new Error("Проверка содержимого файла «" + fileName + "» не прошла; исходники не удалены.");
  }
  return handle;
}

async function uniqueSourceDirectories(candidates) {
  const directories = [];
  for (const { track } of candidates) {
    const directory = track.sourceRootHandle;
    if (!directory) continue;
    let duplicate = false;
    for (const existing of directories) {
      if (directory === existing || (typeof directory.isSameEntry === "function" && await directory.isSameEntry(existing))) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) directories.push(directory);
  }
  return directories;
}

// Originals can be deleted either through a folder handle (browser import) or, in the desktop app, by their disk path.
function canRemoveOriginal(track) {
  if (track.sourceRemoved) return false;
  return Boolean(track.sourceRootHandle)
    || Boolean(desktopShell && track.sourcePath && typeof window.pywebview?.api?.delete_audio_file === "function");
}

async function requestOriginalDeletionAccess(candidates) {
  const handleBased = candidates.filter(({ track }) => track.sourceRootHandle);
  if (!handleBased.length && candidates.length) return;
  candidates = handleBased;
  const directories = await uniqueSourceDirectories(candidates);
  if (!directories.length) throw new Error("Удаление доступно только для файлов, импортированных целой папкой.");
  for (const directory of directories) {
    let permission = await directory.queryPermission?.({ mode: "readwrite" }) ?? "prompt";
    if (permission !== "granted") {
      if (typeof directory.requestPermission !== "function") throw new Error("Браузер не поддерживает безопасный доступ на удаление исходников.");
      permission = await directory.requestPermission({ mode: "readwrite" });
    }
    if (permission !== "granted") throw new Error("Не выдан доступ на изменение исходной папки.");
  }
}

async function removeVerifiedOriginal(track) {
  if (!track.sourceRootHandle && track.sourcePath) {
    const outcome = await window.pywebview.api.delete_audio_file(track.sourcePath, track.fileSize, track.lastModified || 0);
    if (outcome !== true) throw new Error(outcome?.error || "Не удалось удалить исходный файл.");
    return;
  }
  const root = track.sourceRootHandle;
  const parts = String(track.relativePath || "").replaceAll("\\", "/").split("/");
  if (!root || !parts.length || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Не удалось проверить путь исходного файла.");
  }
  const fileName = parts.pop();
  let parent = root;
  for (const part of parts) parent = await parent.getDirectoryHandle(part);
  const sourceHandle = await parent.getFileHandle(fileName);
  const sourceFile = await sourceHandle.getFile();
  if (sourceFile.size !== track.fileSize || (track.lastModified && sourceFile.lastModified !== track.lastModified)) {
    throw new Error("Исходник изменился после импорта и оставлен на месте.");
  }
  await parent.removeEntry(fileName);
}

async function detachDeletedOriginal(track) {
  const cleanupErrors = [];
  const url = audioUrls.get(track.id);
  if (url) {
    try {
      URL.revokeObjectURL(url);
    } catch (error) {
      cleanupErrors.push(error.message);
    }
  }
  audioUrls.delete(track.id);
  dropCachedMedia(track.id);
  mediaFileIds.delete(track.id);
  if (currentAudioId === track.id) {
    try {
      player.pause();
      player.removeAttribute("src");
      player.load();
    } catch (error) {
      cleanupErrors.push(error.message);
    }
    currentAudioId = null;
  }
  track.sourceRemoved = true;
  track.sourceRootHandle = null;
  track.sourceDeleteError = "";
  if (database) {
    try {
      await removeRecord(database, "media", track.id);
    } catch (error) {
      cleanupErrors.push(error.message);
    }
  }
  try {
    await saveTrack(track);
  } catch (error) {
    cleanupErrors.push(error.message);
  }
  return cleanupErrors;
}

async function deleteTrack(id) {
  const track = tracks.find((item) => item.id === id);
  if (!track || !await confirmAction(
    "Вы уверены? Треки будут удалены из базы программы, но ваши исходные аудиофайлы на диске затронуты не будут.",
    "Удалить из базы",
    { destructive: true, title: "Удалить трек?" }
  )) return;
  await removeTracksFromLibrary([id]);
  toast("Трек удалён из локальной базы. Исходник на диске не затронут.");
}

async function deleteSelectedTracks() {
  const ids = [...selectedForSet].filter((id) => tracks.some((track) => track.id === id));
  if (!ids.length) return;
  if (analysisInProgress) {
    toast("Сначала останови анализ, затем удаляй выбранные треки.", "warning");
    return;
  }
  if (!await confirmAction(
    "Вы уверены? Треки будут удалены из базы программы, но ваши исходные аудиофайлы на диске затронуты не будут.",
    "Удалить выбранные",
    { destructive: true, title: "Удалить " + ids.length + " треков?" }
  )) return;
  await removeTracksFromLibrary(ids);
  toast("Удалено из базы: " + ids.length + ". Исходные аудиофайлы на диске не затронуты.");
}

async function clearTrackDatabase() {
  if (!tracks.length) return;
  if (analysisInProgress) {
    toast("Сначала останови анализ, затем очищай базу.", "warning");
    return;
  }
  if (!await confirmAction(
    "Вы уверены? Треки будут удалены из базы программы, но ваши исходные аудиофайлы на диске затронуты не будут.",
    "Очистить базу",
    { destructive: true, title: "Очистить базу треков?" }
  )) return;
  await removeTracksFromLibrary(tracks.map((track) => track.id));
  toast("База треков очищена. Файлы на диске не затронуты.");
}

async function hideTrackFromList(id) {
  const track = tracks.find((item) => item.id === id);
  if (!track) return;
  track.hiddenInList = true;
  selectedForSet.delete(id);
  await saveTrack(track);
  if (activeFilter !== "hidden") activeFilter = "all";
  render();
  toast("Трек скрыт из списка, но сохранён в локальной базе. Его можно вернуть в разделе «Скрытые».");
}

async function restoreTrackToList(id) {
  const track = tracks.find((item) => item.id === id);
  if (!track) return;
  track.hiddenInList = false;
  await saveTrack(track);
  activeFilter = "all";
  render();
  toast("Трек возвращён в список.");
}

async function resetTrackGenreLearning(id) {
  const track = tracks.find((item) => item.id === id);
  if (!track?.audioFingerprint) {
    toast("Для этого трека ещё нет сохранённого примера обучения.", "warning");
    return;
  }
  const isRemembered = genreLearningExamples.some((example) => example.fingerprint === learningFingerprint(track.audioFingerprint));
  if (!isRemembered) {
    toast("В жанровой памяти нет примера именно этого трека.", "warning");
    return;
  }
  if (!await confirmAction("Удалить из памяти сохранённую разметку этого трека? Остальные примеры и жанры не изменятся.", "Сбросить обучение")) return;
  try {
    await removeGenreLearningExamples([learningFingerprint(track.audioFingerprint)]);
  } catch (error) {
    toast("Не удалось сбросить обучение: " + error.message, "error");
    return;
  }
  const result = track.genreResult;
  const baseline = result?.learningMatch?.type === "exact" ? null : result?.top?.[0];
  if (baseline && ["manual", "accepted", "learning"].includes(track.genreOrigin)) {
    track.genre = baseline.genre;
    track.genreSecondary = result.secondaryGenre || "";
    track.genreOrigin = "model";
    track.genreVerified = false;
    track.analysisTasks ??= {};
    track.analysisTasks.genre = "done";
  } else if (["manual", "accepted", "learning"].includes(track.genreOrigin)) {
    track.genre = "";
    track.genreSecondary = "";
    track.genreOrigin = "";
    track.genreVerified = false;
    track.genreResult = null;
    track.analysisTasks ??= {};
    track.analysisTasks.genre = "pending";
  }
  if (track.genreResult) track.genreResult.learningMatch = null;
  track.analysisStatus = track.genre ? "ready" : track.dspAnalyzedAt ? "review" : "unscanned";
  await saveTrack(track);
  render();
  toast(track.genre ? "Пример забыт. Для трека восстановлен прежний результат модели." : "Пример забыт. Запусти анализ жанра, чтобы получить новое определение.");
}

function openTrackContextMenu(id, clientX, clientY) {
  const track = tracks.find((item) => item.id === id);
  if (!track) return;
  const menu = elements.trackContextMenu;
  menu.dataset.trackId = id;
  menu.querySelector('[data-track-action="hide"]').hidden = Boolean(track.hiddenInList);
  menu.querySelector('[data-track-action="restore"]').hidden = !track.hiddenInList;
  menu.querySelector('[data-track-action="reset-learning"]').disabled = !track.audioFingerprint
    || !genreLearningExamples.some((example) => example.fingerprint === learningFingerprint(track.audioFingerprint));
  menu.hidden = false;
  const left = Math.max(6, Math.min(clientX, window.innerWidth - menu.offsetWidth - 6));
  const top = Math.max(6, Math.min(clientY, window.innerHeight - menu.offsetHeight - 6));
  menu.style.left = left + "px";
  menu.style.top = top + "px";
  menu.querySelector('[role="menuitem"]:not([hidden])')?.focus();
}

function trackDisplayName(track) {
  return [track.artist, track.title || parseFilename(track.fileName).title].filter((value) => String(value ?? "").trim()).join(" — ") || track.fileName;
}

async function copyTrackValue(value, label) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      const field = document.createElement("textarea");
      field.value = value;
      field.readOnly = true;
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.append(field);
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      if (!copied) throw new Error("Браузер не разрешил запись в буфер обмена.");
    }
    toast(label + " скопировано.");
  } catch (error) {
    toast("Не удалось скопировать: " + error.message, "error");
  }
}

async function searchTrackOnGoogle(track) {
  const title = cleanTrackName({ title: track.title || parseFilename(track.fileName).title });
  const artist = cleanTrackName({ artist: track.artist });
  const query = [artist, title].filter(Boolean).join(" ") || track.fileName;
  try {
    const api = window.pywebview?.api;
    if (desktopShell && typeof api?.open_web_search === "function") {
      await api.open_web_search(query, localStorage.getItem("the-roll-spotify-browser") || "auto");
      return;
    }
    const url = "https://www.google.com/search?q=" + encodeURIComponent(query);
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (!opened) toast("Браузер заблокировал новую вкладку. Разреши всплывающие окна для O.A. Engine.", "warning");
  } catch (error) {
    toast("Не удалось открыть поиск: " + error.message, "error");
  }
}

async function findTrackInExplorer(track) {
  try {
    const api = window.pywebview?.api;
    if (track.sourcePath && desktopShell && typeof api?.reveal_audio_file === "function") {
      try {
        await api.reveal_audio_file(track.sourcePath);
        toast("Finder · " + track.fileName);
        return;
      } catch {
        toast("Сохранённый путь недоступен; ищу файл по имени.", "warning");
      }
    } else if (!track.sourcePath && !track.quiet) {
      toast("У этого трека нет сохранённого системного пути; поиск выполняется по имени файла.", "warning");
    }
    const response = await fetch("/api/windows/find-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: track.fileName, size: track.fileSize, library_root: track.libraryRoot, relative_path: track.relativePath, locate_only: track.quiet === true })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Windows Search недоступен.");
    toast(result.selected ? "Проводник выделил файл: " + track.fileName : "Проводник ищет исходный файл: " + track.fileName);
  } catch (error) {
    toast("Finder · " + error.message, "error");
  }
}

function closeTrackContextMenu() {
  elements.trackContextMenu.hidden = true;
}

async function removeTracksFromLibrary(ids) {
  const removedIds = new Set(ids);
  if (!removedIds.size) return;
  if (removedIds.has(currentAudioId)) {
    player.pause();
    player.removeAttribute("src");
    player.load();
    currentAudioId = null;
    pendingSeekTrackId = null;
    pendingSeekRatio = null;
  }
  for (const id of removedIds) {
    catalogue.cancel(id);
    const url = audioUrls.get(id);
    if (url) URL.revokeObjectURL(url);
    audioUrls.delete(id);
    aiffPlaybackPrepared.delete(id);
    dropCachedMedia(id);
    mediaFileIds.delete(id);
    selectedForSet.delete(id);
  }
  for (const track of tracks) if (removedIds.has(track.id)) {
    pendingTrackSaves.delete(track.id);
    removedTracks.add(track);
  }
  tracks = tracks.filter((track) => !removedIds.has(track.id));
  playlists = playlists.map((playlist) => ({ ...playlist, trackIds: playlist.trackIds.filter((trackId) => !removedIds.has(trackId)) }));
  if (database) {
    const removals = Array.from(removedIds, async (id) => {
      await Promise.all([removeRecord(database, "tracks", id), removeRecord(database, "media", id)]);
    });
    await Promise.all([...removals, ...playlists.map((playlist) => persistRecord("playlists", playlist))]);
  }
  if (removedIds.has(selectedId)) selectedId = tracks[0]?.id ?? null;
  render();
}

function updateDuplicateSelection() {
  const count = elements.duplicateList.querySelectorAll("[data-remove-duplicate]:checked").length;
  elements.removeDuplicates.disabled = count === 0;
  elements.removeDuplicates.textContent = count ? "Убрать выбранные · " + count : "Убрать выбранные";
}

function showDuplicateGroups() {
  duplicateGroups = findDuplicateGroups(tracks);
  if (!duplicateGroups.length) {
    elements.duplicateList.innerHTML = '<p class="duplicate-empty">Похожих файлов не найдено. Проверены точные совпадения названия/артиста и одинаковый размер с похожим названием.</p>';
    elements.removeDuplicates.disabled = true;
  } else {
    // the best copy is first in every group (lossless over MP3, then more megabytes): it stays, every other copy is ticked for removal
    duplicateGroups.forEach((group) => { group.best = { name: group.tracks[0].fileName, size: group.tracks[0].fileSize }; });
    const verdict = (group, track, trackIndex) => {
      if (trackIndex === 0) return '<small class="duplicate-note is-keep"><b>Останется</b> <span>лучшее качество</span></small>';
      const reason = whyWorse({ name: track.fileName, size: track.fileSize }, group.best);
      return '<small class="duplicate-note"><b>Будет убрано</b>' + (reason ? " <span>" + reason + "</span>" : "") + "</small>";
    };
    elements.duplicateList.innerHTML = duplicateGroups.map((group, groupIndex) => '<section class="duplicate-group"><h3>Группа ' + (groupIndex + 1)
      + '<span>' + escapeHtml(group.reasons.join(" · ")) + '</span></h3>' + group.tracks.map((track, trackIndex) => '<label class="duplicate-track' + (trackIndex === 0 ? " is-best" : "") + '">'
      + '<input type="checkbox" data-remove-duplicate="' + escapeHtml(track.id) + '"' + (trackIndex > 0 ? " checked" : " disabled") + '>'
      + '<span><strong>' + escapeHtml(track.artist ? track.artist + " — " + (track.title || track.fileName) : track.title || track.fileName)
      + '</strong><small>' + escapeHtml(track.fileName) + '</small>' + verdict(group, track, trackIndex) + '</span><small class="duplicate-size">' + formatBytes(track.fileSize) + '</small></label>').join("")
      + '</section>').join("");
    updateDuplicateSelection();
  }
  if (typeof elements.duplicateDialog.showModal === "function") elements.duplicateDialog.showModal();
  else toast("Этот браузер не поддерживает окно списка дубликатов.", "warning");
}

async function removeSelectedDuplicates() {
  const ids = Array.from(elements.duplicateList.querySelectorAll("[data-remove-duplicate]:checked"), (input) => input.dataset.removeDuplicate);
  if (!ids.length) return;
  if (!await confirmAction(
    "Вы уверены? Треки будут удалены из базы программы, но ваши исходные аудиофайлы на диске затронуты не будут.",
    "Удалить выбранные",
    { destructive: true, title: "Удалить дубликаты из базы?" }
  )) return;
  const removedItems = ids.map((id) => tracks.find((track) => track.id === id)).filter(Boolean)
    .map((track) => ({ name: trackDisplayName(track), file: track.fileName, size: track.fileSize ? formatBytes(track.fileSize) : "" }));
  await removeTracksFromLibrary(ids);
  recordLogEvent("duplicates-removed", { removedDuplicates: removedItems });
  elements.duplicateDialog.close();
  toast("Убрано из библиотеки: " + ids.length + ". Исходные файлы остались на диске.");
}

function setTrackPlayingState() {
  const playing = !player.paused && !player.ended;
  elements.playTrack.setAttribute("aria-label", playing ? "Приостановить" : "Воспроизвести");
  elements.playTrack.innerHTML = playing
    ? '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4h3v12H6zM12 4h3v12h-3z"/></svg>'
    : '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6z"/></svg>';
  if (folderView) scheduleFolderRender();
  for (const button of elements.trackRows.querySelectorAll("[data-play-track]")) {
    const rowPlaying = playing && button.dataset.playTrack === currentAudioId;
    const title = tracks.find((track) => track.id === button.dataset.playTrack)?.title || "трек";
    button.classList.toggle("is-playing", rowPlaying);
    button.setAttribute("aria-label", (rowPlaying ? "Приостановить " : "Воспроизвести ") + title);
    button.innerHTML = rowPlaying
      ? '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4h3v12H6zM12 4h3v12h-3z"/></svg>'
      : '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6z"/></svg>';
  }
  renderPlayerDock();
}

function setMasterVolume(value) {
  const volume = Math.max(0, Math.min(1, Number(value) || 0));
  player.volume = volume;
  elements.masterVolume.value = String(volume);
  elements.masterVolumeValue.value = Math.round(volume * 100) + "%";
  elements.masterVolumeValue.textContent = elements.masterVolumeValue.value;
  elements.globalVolume.value = String(volume);
  elements.globalVolumeValue.value = elements.masterVolumeValue.value;
  elements.globalVolumeValue.textContent = elements.masterVolumeValue.value;
  try {
    localStorage.setItem("the-roll-master-volume", String(volume));
  } catch {
    return;
  }
}

function restartSelectedTrack() {
  const track = selectedTrack();
  if (!track || !hasTrackMedia(track.id)) return;
  seekToRatio(0);
}

function stopSelectedTrack() {
  if (!selectedTrack() || !hasTrackMedia(selectedId)) return;
  playbackRequestId += 1;
  player.pause();
  seekToRatio(0);
  setTrackPlayingState();
}

function syncPlayerMetadata() {
  const track = tracks.find((item) => item.id === currentAudioId);
  if (!track || !Number.isFinite(player.duration) || player.duration <= 0) return;
  const durationChanged = track.duration !== player.duration;
  track.duration = player.duration;
  if (pendingSeekTrackId === track.id && pendingSeekRatio !== null) {
    try {
      player.currentTime = pendingSeekRatio * player.duration;
      pendingSeekRatio = null;
      pendingSeekTrackId = null;
    } catch {
      return;
    }
  }
  if (selectedId === track.id) elements.trackDuration.textContent = formatDuration(player.duration);
  if (durationChanged) void saveTrack(track);
  updatePlayerProgress();
}

async function playTrackById(id) {
  const requestId = ++playbackRequestId;
  const track = tracks.find((item) => item.id === id);
  if (!track || !hasTrackMedia(id)) {
    toast("Файл недоступен в локальном хранилище.", "error");
    return;
  }
  if (selectedId !== id) selectTrack(id);
  try {
    const file = await loadTrackMedia(id);
    if (requestId !== playbackRequestId) return;
    if (!file) throw new Error("Файл не найден в локальной базе. Импортируй его снова.");
    if (isAiffFile(file) && !aiffPlaybackPrepared.has(id)) await prepareLocalPlayback(track);
    if (requestId !== playbackRequestId) return;
    ensurePlayerTrackLoaded(track);
    if (!player.paused && !player.ended && currentAudioId === id) player.pause();
    else {
      if (player.ended) player.currentTime = 0;
      await player.play();
    }
  } catch (error) {
    if (requestId !== playbackRequestId || error.name === "AbortError") return;
    toast("Не удалось воспроизвести «" + track.fileName + "»: " + error.message, "error");
  }
  setTrackPlayingState();
}

function resetFilters() {
  activeFilter = "all";
  searchText = "";
  elements.search.value = "";
  render();
}

// ---- Library folder view: the files of a genre folder on disk, with DJ housekeeping tools ----
let folderView = null;
let tagsView = null; // the tags window has its own folders: choosing one there leaves the main window as it is
let folderRenderTimer = null;

// ---- A genre tab of the DJ base works like «All Tracks»: same table, search, columns, wave colours and buttons. Its files are shown as
// tracks that live only in memory (id "djb:<path>"); their audio is read from the base when needed. Only training and export stay in
// «All Tracks».
function baseViewOpen() {
  return Boolean(folderView?.fromIndex);
}

function inBaseView(track) {
  const path = track.djBasePath;
  return Boolean(path) && folderView.folderSet.has(path.slice(0, Math.max(0, path.lastIndexOf("/"))));
}

function listedInView(track) {
  return baseViewOpen() ? inBaseView(track) : !track.hiddenInList;
}

function refreshBaseTrack(track, entry) {
  const metadata = mergeTrackMetadata(entry.name, { artist: entry.artist, title: entry.title, album: entry.album, year: entry.year });
  // a genre chosen by hand and not written yet survives a re-read of the base
  const manual = track.genreOrigin === "manual" ? { genre: track.genre, genreSecondary: track.genreSecondary, genreOrigin: "manual" } : null;
  Object.assign(track, {
    fileName: entry.name, relativePath: entry.path, fileSize: Number(entry.size) || 0, lastModified: Number(entry.mtime) || 0,
    title: metadata.title, artist: metadata.artist, album: metadata.album, year: metadata.year,
    bpm: track.bpm ?? metadata.bpm ?? null, key: track.key || metadata.key || "", camelot: track.camelot || metadata.camelot || ""
  });
  applyDjBaseEntry(track, entry);
  if (manual) Object.assign(track, manual);
  track.hiddenInList = true; // never part of «All Tracks»
  track.djPreview = true;
  track.djEntryRef = entry;
}

function baseTrackFromEntry(entry) {
  const track = {
    id: "djb:" + entry.path, djVirtual: true, fileType: "", sourcePath: "", importToken: "", genre: "", genreSecondary: "", genreOrigin: "",
    genreVerified: false, bpm: null, key: "", camelot: "", duration: null, energy: null, energyLabel: "", waveform: [], genreResult: null,
    analysisStatus: "unscanned", analysisError: "", analysisTasks: {}, metadataEdited: false, mediaMissing: false, importedAt: 0
  };
  refreshBaseTrack(track, entry);
  track.isAcapella = isAcapellaName(entry.name + " " + (track.title || ""));
  return track;
}

// Brings the memory tracks in line with the base: the files of the open tab get one, files that are gone (moved, renamed, deleted) or that
// were imported for real lose theirs.
function syncBaseTracks() {
  const real = new Set(tracks.filter((track) => track.djBasePath && !track.djVirtual).map((track) => track.djBasePath));
  const have = new Set();
  for (let index = tracks.length - 1; index >= 0; index -= 1) {
    const track = tracks[index];
    if (!track.djVirtual) continue;
    const entry = djBase.byPath?.get(track.djBasePath);
    if (!entry || real.has(track.djBasePath)) {
      tracks.splice(index, 1);
      selectedForSet.delete(track.id);
      continue;
    }
    if (track.djEntryRef !== entry) refreshBaseTrack(track, entry);
    have.add(track.djBasePath);
  }
  if (!baseViewOpen()) return;
  for (const { djEntry: entry } of folderView.files) {
    if (entry && !real.has(entry.path) && !have.has(entry.path)) tracks.push(baseTrackFromEntry(entry));
  }
}

const dropShadowedBaseTracks = syncBaseTracks;

// The tags window and the DJ tools keep their own ticks (file indexes): they follow the ticks of the table.
function pullBaseSelection() {
  const checked = new Set(tracks.filter((track) => selectedForSet.has(track.id) && track.djBasePath).map((track) => track.djBasePath));
  folderView.selected = new Set(folderView.files.flatMap((file, index) => (checked.has(file.djEntry?.path) ? [index] : [])));
}

function pushBaseSelection() {
  const chosen = new Set(Array.from(folderView.selected, (index) => folderView.files[index]?.djEntry?.path).filter(Boolean));
  for (const track of tracks) {
    if (!inBaseView(track)) continue;
    if (chosen.has(track.djBasePath)) selectedForSet.add(track.id);
    else selectedForSet.delete(track.id);
  }
}

// The main analyse button: in a genre tab the chosen checks are measured again even where they are done, so the result can be written back.
function runAnalyzeButton() {
  if (analysisInProgress || !folderView) return runSelectiveAnalysis();
  if (!baseViewOpen()) return addDjFilesToQueue({ scanNow: true, rescan: true });
  const scope = analysisScopeTracks();
  for (const track of scope) {
    track.analysisTasks ??= {};
    for (const task of selectedAnalysisTasks()) track.analysisTasks[task] = "pending";
  }
  return runSelectiveAnalysis(scope);
}

function formatMegabytes(bytes) {
  return (bytes / 1048576).toFixed(1) + " МБ";
}

function syncFolderViewVisibility() {
  const open = Boolean(folderView);
  const base = baseViewOpen(); // a genre tab of the base: the main table instead of the plain file list
  document.body.classList.toggle("is-base-view", base);
  byId("folder-view").hidden = !open || base;
  byId("folder-tools").hidden = !open;
  byId("track-shell").hidden = open && !base;
  document.querySelectorAll(".library-main .import-surface, .library-main .crate-overview")
    .forEach((section) => section.toggleAttribute("hidden", open));
  document.querySelector(".library-main .table-tools").toggleAttribute("hidden", open && !base);
  if (open) {
    elements.librarySubtitle.textContent = "Папка «" + folderView.path + "» · " + folderView.files.length + " файлов на диске";
  }
  renderWorkflow();
}

// ---- columns of the folder table: drag a heading to move the column, drag its right edge to resize, right-click a heading to hide or show
// columns. The order, the widths and the hidden columns are remembered.
const FOLDER_COLUMNS = {
  name: { label: "ФАЙЛ", width: 320 }, artist: { label: "АРТИСТ", width: 170 }, title: { label: "НАЗВАНИЕ", width: 210 },
  genre: { label: "ЖАНР", width: 150 }, bpm: { label: "BPM", width: 72 }, key: { label: "KEY", width: 72 }, energy: { label: "ENERGY", width: 84 },
  size: { label: "РАЗМЕР", width: 92 }
};
const FOLDER_COLUMNS_STORAGE = "oa-engine.folder-columns";
const folderUi = { resizing: false, dragged: "" };

function loadFolderColumns() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(FOLDER_COLUMNS_STORAGE) || "null");
  } catch {
    saved = null;
  }
  const known = Object.keys(FOLDER_COLUMNS);
  const order = Array.isArray(saved?.order) ? saved.order.filter((id) => known.includes(id)) : [];
  known.forEach((id) => { if (!order.includes(id)) order.push(id); });
  const widths = {};
  known.forEach((id) => {
    const width = Number(saved?.widths?.[id]);
    widths[id] = Number.isFinite(width) ? Math.min(900, Math.max(44, Math.round(width))) : FOLDER_COLUMNS[id].width;
  });
  // the file name always stays: without it a row tells nothing
  const hidden = Array.isArray(saved?.hidden) ? saved.hidden.filter((id) => known.includes(id) && id !== "name") : [];
  return { order, widths, hidden };
}

let folderColumns = loadFolderColumns();
const shownFolderColumns = () => folderColumns.order.filter((id) => !folderColumns.hidden.includes(id));

function fitFolderTable() {
  fitFileColumns("folder-scroll", "folder-cols", folderColumns.widths, 84);
}

function saveFolderColumns() {
  try {
    localStorage.setItem(FOLDER_COLUMNS_STORAGE, JSON.stringify(folderColumns));
  } catch {
    // storage blocked: the layout simply is not remembered
  }
}

function renderFolderHead() {
  const shown = shownFolderColumns();
  byId("folder-cols").innerHTML = '<col style="width:44px"><col style="width:40px">'
    + shown.map((id) => '<col data-col="' + id + '" style="width:' + folderColumns.widths[id] + 'px">').join("");
  byId("folder-head").innerHTML = '<th class="check-cell"><label class="track-check-target"><input class="track-check" type="checkbox" id="folder-check-all" aria-label="Отметить все"></label></th>'
    + '<th><span class="sr-only">Играть</span></th>'
    + shown.map((id) => '<th data-col="' + id + '" draggable="true" title="Перетащи — порядок, край — ширина, правая кнопка — какие колонки показывать">'
      + '<span class="col-label">' + escapeHtml(FOLDER_COLUMNS[id].label) + '</span><span class="col-resize" data-resize="' + id + '" aria-hidden="true"></span></th>').join("");
  fitFolderTable();
  syncFolderCheckAll();
}

function folderCellHtml(id, file) {
  const entry = file.djEntry;
  if (id === "name") {
    return '<td class="track-name-cell"><span class="track-title">' + escapeHtml(file.name) + "</span>"
      + (folderView.paths.length > 1 ? '<span class="track-artist">' + escapeHtml(file.folder) + "</span>" : "") + "</td>";
  }
  if (id === "artist") return "<td>" + escapeHtml(file.tags?.artist || "—") + "</td>";
  if (id === "title") return "<td>" + escapeHtml(file.tags?.title || "—") + "</td>";
  if (id === "genre") {
    const tagGenre = file.tags?.genre || "";
    const folderGenre = file.folder.split("/").pop().split(" - ").map(canonicalGenreName).join(" / ");
    const mismatch = tagGenre && !normalizeGenreFolder(file.folder.split("/").pop()).includes(normalizeGenreFolder(tagGenre));
    return '<td class="' + (mismatch ? "folder-mismatch" : "") + '"' + (mismatch ? ' title="' + escapeHtml("В теге: " + tagGenre) + '"' : "") + ">" + escapeHtml(folderGenre || "—") + "</td>";
  }
  if (id === "bpm") return '<td class="numeric-value">' + escapeHtml((entry && Number.isFinite(entry.bpm) ? String(Math.round(entry.bpm * 10) / 10) : file.tags?.bpm) || "—") + "</td>";
  if (id === "key") return "<td>" + escapeHtml((entry ? entry.camelot || entry.key : file.tags?.key) || "—") + "</td>";
  if (id === "energy") return '<td class="numeric-value">' + (entry && Number.isFinite(entry.energy) ? String(Math.round(entry.energy)) : "—") + "</td>";
  return '<td class="numeric-value">' + formatMegabytes(file.size) + "</td>";
}

function showFolderColumnMenu(x, y) {
  let menu = byId("folder-column-menu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "folder-column-menu";
    menu.className = "column-menu";
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    menu.addEventListener("change", (event) => {
      const id = event.target.dataset.colToggle;
      if (!id) return;
      folderColumns.hidden = event.target.checked ? folderColumns.hidden.filter((item) => item !== id) : [...folderColumns.hidden, id];
      saveFolderColumns();
      renderFolderHead();
      renderFolderView();
    });
    menu.addEventListener("click", (event) => {
      if (!event.target.closest("[data-col-reset]")) return;
      try {
        localStorage.removeItem(FOLDER_COLUMNS_STORAGE);
      } catch {
        // nothing stored
      }
      folderColumns = loadFolderColumns();
      menu.hidden = true;
      renderFolderHead();
      renderFolderView();
    });
    document.addEventListener("pointerdown", (event) => { if (!menu.hidden && !menu.contains(event.target)) menu.hidden = true; });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") menu.hidden = true; });
  }
  menu.innerHTML = '<div class="column-menu-title">Колонки</div>'
    + folderColumns.order.map((id) => '<label><input type="checkbox" data-col-toggle="' + id + '"' + (folderColumns.hidden.includes(id) ? "" : " checked")
      + (id === "name" ? " disabled" : "") + "> " + escapeHtml(FOLDER_COLUMNS[id].label) + "</label>").join("")
    + '<button class="text-button" type="button" data-col-reset>Колонки по умолчанию</button>';
  menu.hidden = false;
  const box = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - box.width - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - box.height - 8)) + "px";
}

function wireFolderColumns() {
  const head = byId("folder-head");
  renderFolderHead();
  new ResizeObserver(() => fitFolderTable()).observe(byId("folder-scroll"));
  head.addEventListener("change", (event) => {
    if (event.target.id !== "folder-check-all" || !folderView) return;
    folderView.selected = event.target.checked ? new Set(folderView.files.map((_, index) => index)) : new Set();
    renderFolderView();
  });
  head.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    showFolderColumnMenu(event.clientX, event.clientY);
  });
  head.addEventListener("pointerdown", (event) => {
    const grip = event.target.closest("[data-resize]");
    if (!grip) return;
    event.preventDefault();
    event.stopPropagation();
    const id = grip.dataset.resize;
    const startX = event.clientX;
    const startWidth = folderColumns.widths[id];
    folderUi.resizing = true;
    grip.setPointerCapture(event.pointerId);
    const move = (moveEvent) => {
      folderColumns.widths[id] = Math.min(900, Math.max(44, Math.round(startWidth + moveEvent.clientX - startX)));
      fitFolderTable();
    };
    const stop = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", stop);
      grip.removeEventListener("pointercancel", stop);
      saveFolderColumns();
      setTimeout(() => { folderUi.resizing = false; }, 0); // the click that ends a resize does nothing else
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", stop);
    grip.addEventListener("pointercancel", stop);
  });
  const clearMarks = () => head.querySelectorAll(".drop-before, .drop-after, .is-dragging").forEach((cell) => cell.classList.remove("drop-before", "drop-after", "is-dragging"));
  head.addEventListener("dragstart", (event) => {
    const heading = event.target.closest?.("th[data-col]");
    if (!heading || folderUi.resizing) {
      event.preventDefault();
      return;
    }
    folderUi.dragged = heading.dataset.col;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", folderUi.dragged);
    heading.classList.add("is-dragging");
  });
  head.addEventListener("dragover", (event) => {
    const heading = event.target.closest("th[data-col]");
    if (!folderUi.dragged || !heading) return;
    event.preventDefault();
    const box = heading.getBoundingClientRect();
    const after = event.clientX > box.left + box.width / 2;
    head.querySelectorAll(".drop-before, .drop-after").forEach((cell) => { if (cell !== heading) cell.classList.remove("drop-before", "drop-after"); });
    heading.classList.toggle("drop-after", after);
    heading.classList.toggle("drop-before", !after);
  });
  head.addEventListener("drop", (event) => {
    const heading = event.target.closest("th[data-col]");
    if (!folderUi.dragged || !heading) return;
    event.preventDefault();
    const target = heading.dataset.col;
    if (target !== folderUi.dragged) {
      const order = folderColumns.order.filter((id) => id !== folderUi.dragged);
      order.splice(order.indexOf(target) + (heading.classList.contains("drop-after") ? 1 : 0), 0, folderUi.dragged);
      folderColumns.order = order;
      saveFolderColumns();
      renderFolderHead();
      renderFolderView();
    }
    folderUi.dragged = "";
    clearMarks();
  });
  head.addEventListener("dragend", () => {
    folderUi.dragged = "";
    clearMarks();
  });
}

function renderFolderView() {
  if (!folderView) return;
  // while the tags window covers it, the folder list is not redrawn on every change: once, when the window closes
  if (byId("tags-dialog").open) {
    tagsUi.folderStale = true;
    renderTagsView();
    return;
  }
  if (baseViewOpen()) {
    syncBaseTracks();
    render();
    return;
  }
  const { files, selected } = folderView;
  byId("folder-empty").hidden = files.length > 0;
  const shown = shownFolderColumns();
  byId("folder-rows").innerHTML = files.map((file, index) => {
    const entry = file.djEntry;
    const playing = Boolean(entry) && tracks.some((track) => track.djBasePath === entry.path && track.id === currentAudioId && !player.paused && !player.ended);
    return '<tr class="track-row" data-folder-index="' + index + '">'
      + '<td class="check-cell"><label class="track-check-target"><input class="track-check" type="checkbox" data-folder-check="' + index + '"'
      + (selected.has(index) ? " checked" : "") + ' aria-label="Отметить ' + escapeHtml(file.name) + '"></label></td>'
      + '<td data-column="play"><button class="row-play' + (playing ? " is-playing" : "") + '" data-folder-play="' + index + '" type="button" aria-label="'
      + (playing ? "Приостановить " : "Воспроизвести ") + escapeHtml(file.name) + '"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="'
      + (playing ? "M6 4h3v12H6zM12 4h3v12h-3z" : "m7 4 9 6-9 6z") + '"/></svg></button></td>'
      + shown.map((id) => folderCellHtml(id, file)).join("") + "</tr>";
  }).join("");
  byId("folder-count").textContent = files.length + (files.length === 1 ? " файл" : " файлов");
  byId("folder-selection").textContent = t(selected.size ? selected.size + " отмечено" : "ничего не отмечено");
  syncFolderCheckAll();
  syncFolderViewVisibility();
  renderTagsView();
}

// the header checkbox: checked when every file is, a dash when only some are
function syncFolderCheckAll() {
  const box = byId("folder-check-all");
  const count = folderView?.files.length ?? 0;
  const selected = folderView?.selected.size ?? 0;
  box.checked = count > 0 && selected === count;
  box.indeterminate = selected > 0 && selected < count;
}

function scheduleFolderRender() {
  if (folderRenderTimer !== null) return;
  folderRenderTimer = window.setTimeout(() => {
    folderRenderTimer = null;
    renderFolderView();
  }, 250);
}

async function loadFolderFiles(path) {
  const handle = await findExistingExportDirectory(path);
  if (!handle || typeof handle.values !== "function") throw new Error("Папка недоступна.");
  const files = [];
  for await (const entry of handle.values()) {
    if (entry.kind !== "file" || !isSupportedAudioFile({ name: entry.name })) continue;
    const file = await entry.getFile();
    files.push({ name: entry.name, size: file.size, lastModified: file.lastModified, handle: entry, dir: handle, folder: path, tags: null, group: 0 });
  }
  return { handle, files };
}

async function loadFolderTags(view) {
  await runConcurrentQueue(view.files, 3, async (file) => {
    if (folderView !== view && tagsView !== view) return;
    try {
      const real = await file.handle.getFile();
      file.tags = /\.mp3$/i.test(file.name) ? await readMp3Tags(real) : {};
    } catch {
      file.tags = {};
    }
    scheduleFolderRender();
  });
}

// A track taken from the DJ database already has a genre (its folder) and whatever earlier scans measured; everything else stays empty and pending.
function applyDjBaseEntry(track, entry) {
  track.djBasePath = entry.path;
  track.analysisTasks ??= {};
  const genre = canonicalGenreName(entry.genre);
  if (genre && getGenreFolderSegments(genre)[0] !== "Needs review") {
    track.genre = genre;
    track.genreSecondary = canonicalGenreName(entry.genreSecondary);
    track.genreOrigin = "library";
    track.genreVerified = true;
    track.analysisTasks.genre = "done";
  }
  if (Number.isFinite(entry.bpm)) track.bpm = entry.bpm;
  if (entry.camelot) track.camelot = entry.camelot;
  if (entry.key) track.key = entry.key;
  if (Number.isFinite(entry.energy)) { track.energy = entry.energy; track.energyLabel = entry.energyLabel || track.energyLabel; }
  for (const task of ["bpm", "key", "energy"]) if (entry.tasks?.[task] === "done") track.analysisTasks[task] = "done";
  track.analysisStatus = getTrackAnalysisState(track);
  if (entry.preview) { track.hiddenInList = true; track.djPreview = true; }
}

// Brings files of the DJ database into the track list (as hidden previews for playing, or as normal tracks for scanning) and returns the tracks.
async function importDjEntries(entries, { preview = false } = {}) {
  const realFor = (path) => tracks.find((track) => track.djBasePath === path && !track.djVirtual);
  const missing = entries.filter((entry) => !realFor(entry.path));
  if (missing.length) {
    const items = [];
    for (const entry of missing) {
      if (djBaseConfigured()) {
        const record = await openDjBaseFile(entry.path);
        items.push({
          name: record.name, size: Number(record.size), lastModified: Number(record.lastModified) || 0, type: record.type || "application/octet-stream",
          relativePath: record.relativePath || entry.path, sourcePath: record.sourcePath || "", token: record.token,
          loadFile: () => fetchDesktopAudioFile(record), djBase: { ...entry, preview }
        });
      } else if (entry.file) {
        items.push({ file: entry.file, relativePath: entry.path, djBase: { ...entry, preview } });
      }
    }
    await ingestFiles(items);
  }
  const result = [];
  dropShadowedBaseTracks();
  for (const entry of entries) {
    const track = realFor(entry.path);
    if (!track) continue;
    if (!preview && track.djPreview) {
      track.djPreview = false;
      track.hiddenInList = false;
      await saveTrack(track);
    }
    result.push(track);
  }
  return result;
}

async function djEntryFor(file) {
  if (file.djEntry) return file.djEntry;
  // folder opened through a folder handle (no saved index): take the real file from the disk
  const real = await file.handle.getFile();
  const folderName = file.folder.split("/").pop();
  return {
    path: file.folder + "/" + file.name, folder: file.folder, name: file.name, genre: folderName.split(" - ")[0],
    genreSecondary: folderName.split(" - ")[1] || "", file: real, tasks: {}
  };
}

async function playDjFile(file) {
  try {
    const [track] = await importDjEntries([await djEntryFor(file)], { preview: true });
    if (!track) throw new Error("Не удалось подготовить файл.");
    await playTrackById(track.id);
  } catch (error) {
    toast("Не удалось воспроизвести «" + file.name + "»: " + error.message, "error");
  }
}

function checkedFolderFiles() {
  if (!folderView) return [];
  if (baseViewOpen() && !byId("tags-dialog").open) pullBaseSelection();
  const { files, selected } = folderView;
  return Array.from(selected).sort((first, second) => first - second).map((index) => files[index]).filter(Boolean);
}

async function addDjFilesToQueue({ scanNow = false, rescan = false } = {}) {
  const files = checkedFolderFiles();
  if (!files.length) {
    toast("Сначала отметь галочками треки в списке.", "warning");
    return;
  }
  if (scanNow && analysisInProgress) {
    toast("Основной анализ уже идёт. Дождись его завершения или добавь треки в основную очередь.", "warning");
    return;
  }
  try {
    const entries = await Promise.all(files.map(djEntryFor));
    const imported = await importDjEntries(entries, { preview: scanNow });
    if (!imported.length) return;
    // a re-scan measures the chosen checks again even where they are already done
    if (rescan) for (const track of imported) {
      track.analysisTasks ??= {};
      for (const task of selectedAnalysisTasks()) track.analysisTasks[task] = "pending";
    }
    if (scanNow) await runSelectiveAnalysis(imported);
    else toast("В основную очередь добавлено: " + imported.length + ". Запусти анализ кнопкой справа.");
  } catch (error) {
    toast("Не удалось подготовить треки: " + error.message, "error");
  }
}

function viewTagsFromEntry(entry) {
  return {
    artist: entry.artist, title: entry.title, genre: entry.tagGenre, album: entry.album || "", year: entry.year || "", comment: entry.comment || "",
    // what is written in the file, not what the analysis measured: a removed BPM or Key tag must show as empty
    bpm: entry.tagBpm ?? (Number.isFinite(entry.bpm) ? String(Math.round(entry.bpm * 10) / 10) : ""), key: entry.tagKey ?? (entry.camelot || entry.key || "")
  };
}

function viewFileFromEntry(entry) {
  return { name: entry.name, size: entry.size, lastModified: entry.mtime, handle: null, dir: null, folder: entry.folder, djEntry: entry, tags: viewTagsFromEntry(entry), group: 0 };
}

function refreshFolderViewEntry(entry) {
  const file = folderView?.files.find((item) => item.djEntry?.path === entry.path);
  if (!file) return;
  file.djEntry = entry;
  file.tags = viewTagsFromEntry(entry);
  scheduleFolderRender();
}

// The files of some library folders: from the saved index of the DJ base, else read through the browser's folder handle (null when the
// browser was not allowed in).
async function buildFolderView(paths, title = String(paths).split("/").pop()) {
  paths = [].concat(paths);
  const byName = (first, second) => first.name.localeCompare(second.name, undefined, { numeric: true });
  if (djBaseConfigured()) {
    const wanted = new Set(paths);
    const files = djBase.files.filter((entry) => wanted.has(entry.folder)).map(viewFileFromEntry).sort(byName);
    return { path: title, paths, folderSet: new Set(paths), handle: null, files, selected: new Set(), fromIndex: true };
  }
  if (libraryDirectoryAccess !== "granted" && !await refreshLibraryFolders({ requestPermission: true })) return null;
  const loaded = await Promise.all(paths.map(loadFolderFiles));
  const view = { path: title, paths, handle: loaded.length === 1 ? loaded[0].handle : null, files: loaded.flatMap((item) => item.files).sort(byName), selected: new Set() };
  void loadFolderTags(view);
  return view;
}

// the same ticks in another view of files (by folder and name)
function copyFolderSelection(from, to) {
  const ticked = new Set(Array.from(from.selected, (index) => from.files[index]).filter(Boolean).map((file) => file.folder + "/" + file.name));
  to.selected = new Set(to.files.flatMap((file, index) => (ticked.has(file.folder + "/" + file.name) ? [index] : [])));
}

async function openFolderView(paths, title = String(paths).split("/").pop()) {
  paths = [].concat(paths);
  try {
    if (folderRenderTimer !== null) {
      clearTimeout(folderRenderTimer);
      folderRenderTimer = null;
    }
    const view = await buildFolderView(paths, title);
    if (!view) return;
    // ticks of another tab (or of «All Tracks») never carry over: the buttons act on what is ticked in this table
    if (view.fromIndex && (!baseViewOpen() || folderView.paths.join("\n") !== paths.join("\n"))) selectedForSet.clear();
    folderView = view;
    renderFolderView();
  } catch (error) {
    folderView = null;
    syncFolderViewVisibility();
    toast("Не удалось открыть папку «" + title + "»: " + error.message, "error");
  }
}

function closeFolderView() {
  if (!folderView) return;
  if (baseViewOpen()) selectedForSet.clear();
  folderView = null;
  syncFolderViewVisibility();
}

// Files listed from the saved index have no folder handles yet: the operations that change files on disk get them (and the browser's permission) here.
async function ensureFolderHandles() {
  if (!folderView?.fromIndex || folderView.files.every((file) => file.handle)) return true;
  if (!libraryDirectory) {
    toast("Чтобы менять файлы, выбери папку базы в настройках (блок «Экспорт в базу»): браузеру нужно разрешение на запись.", "warning");
    return false;
  }
  if (!await requestLibraryWriteAccess()) {
    toast("Разреши доступ к папке библиотеки, чтобы прочитать жанровые каталоги.", "warning");
    return false;
  }
  const directories = new Map();
  for (const file of folderView.files) {
    if (file.handle) continue;
    if (!directories.has(file.folder)) directories.set(file.folder, await findExistingExportDirectory(file.folder));
    const directory = directories.get(file.folder);
    if (!directory) throw new Error("Папка «" + file.folder + "» не найдена в выбранной папке записи. Выбери ту же папку, что указана как база.");
    file.dir = directory;
    file.handle = await directory.getFileHandle(file.name);
  }
  return true;
}

async function afterFolderWrite() {
  if (!folderView?.fromIndex) return;
  const { paths, path } = folderView;
  await loadDjBase();
  await openFolderView(paths, path);
}

function folderTargets() {
  const { files, selected } = folderView;
  const indexes = selected.size ? Array.from(selected) : files.map((_, index) => index);
  return indexes.sort((first, second) => first - second).map((index) => ({ index, file: files[index] }));
}

function confirmFolderPlan({ title, summary, rows, note, applyLabel }) {
  const dialog = byId("folder-confirm-dialog");
  byId("folder-confirm-title").textContent = title;
  byId("folder-confirm-summary").textContent = summary;
  byId("folder-confirm-note").textContent = note || "";
  byId("folder-confirm-apply").textContent = applyLabel;
  byId("folder-confirm-list").innerHTML = rows.slice(0, 250).map(([from, to]) => (
    "<li><span>" + escapeHtml(from) + "</span>" + (to ? "<code>" + escapeHtml(to) + "</code>" : "") + "</li>"
  )).join("") + (rows.length > 250 ? '<li class="export-preview-more">Показаны первые 250 из ' + rows.length + ".</li>" : "");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
  });
}

async function writeIntoFolder(directory, name, blob) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  await writer.write(blob);
  await writer.close();
  const written = await handle.getFile();
  if (written.size !== blob.size) throw new Error("Проверка размера файла «" + name + "» не прошла.");
  return handle;
}

async function renameFolderFile(file, newName) {
  const directory = file.dir;
  if (typeof file.handle.move === "function") {
    await file.handle.move(newName);
    return file.handle;
  }
  const source = await file.handle.getFile();
  const handle = await writeIntoFolder(directory, newName, source);
  await directory.removeEntry(file.name);
  return handle;
}

// What a scan found goes into the files of the base where they lie, without exporting them again: the clean name (when the name check was
// run), the folder of a changed genre, and BPM / Key / genre tags of MP3s. Every change is listed for confirmation first.
async function applyScanToBase() {
  if (!folderView.fromIndex || !djBaseConfigured()) {
    toast("Работает для папок диджейской базы: укажи её путь в «Настройках».", "warning");
    return;
  }
  // in a genre tab nothing ticked means every track of the tab that has something to write
  let files = checkedFolderFiles();
  if (!files.length && baseViewOpen()) files = folderView.files;
  if (!files.length) {
    toast("Сначала отметь галочками треки в списке.", "warning");
    return;
  }
  const plan = [];
  for (const file of files) {
    const track = file.djEntry && tracks.find((item) => item.djBasePath === file.djEntry.path);
    if (!track) continue;
    const name = track.analysisTasks?.name === "done" ? cleanNameFor(file.name) : file.name;
    // the genre of the folder itself is not a change: only a genre set by hand or by a scan moves the file
    const genreKnown = Boolean(track.genre) && !requiresGenreReview(track) && track.genreOrigin !== "library";
    const target = genreKnown ? exportFolderForTrack(track, libraryFolders) : file.folder;
    const folder = normalizeGenreFolder(target) === normalizeGenreFolder(file.folder) ? file.folder : target;
    const tags = {};
    if (isMp3File(file)) {
      if (track.analysisTasks?.bpm === "done" && Number.isFinite(track.bpm)) tags.bpm = String(Math.round(track.bpm));
      if (track.analysisTasks?.key === "done" && (track.camelot || track.key)) tags.key = track.camelot || track.key;
      if (genreKnown) tags.genre = canonicalGenreName(track.genre);
      for (const field of Object.keys(tags)) if (String(file.tags?.[field] ?? "") === tags[field]) delete tags[field];
    }
    if (name !== file.name || folder !== file.folder || Object.keys(tags).length) plan.push({ file, track, name, folder, tags });
  }
  if (!plan.length) {
    toast("У отмеченных треков менять нечего: отсканируй их или выбери другие.", "warning");
    return;
  }
  if (!await confirmFolderPlan({
    title: "Изменения в базу", summary: "Будет изменено файлов: " + plan.length + ".", applyLabel: "Записать",
    note: "Файлы меняются на месте, в папке базы; повторный экспорт не нужен. Звук не трогается.",
    rows: plan.map(({ file, name, folder, tags }) => [file.folder + "/" + file.name, [
      folder !== file.folder || name !== file.name ? "→ " + folder + "/" + name : "",
      Object.entries(tags).map(([field, value]) => TAG_LABELS[field] + ": " + value).join(" · ")
    ].filter(Boolean).join("  ")])
  })) return;
  let done = 0;
  const errors = [];
  for (const { file, track, name, folder, tags } of plan) {
    try {
      let entry = file.djEntry;
      if (Object.keys(tags).length) entry = await writeDjBaseTags(entry.path, tags, []);
      if (name !== file.name || folder !== file.folder) entry = await renameDjBaseFile(entry.path, name, folder !== file.folder ? folder : "");
      if (track.djVirtual) {
        // a track only shown from the base is read again from its new place
        tracks.splice(tracks.indexOf(track), 1);
        selectedForSet.delete(track.id);
      } else {
        track.djBasePath = entry.path;
        await saveTrack(track);
      }
      done += 1;
    } catch (error) {
      errors.push(file.name + ": " + error.message);
    }
  }
  await afterFolderWrite(); // the base is read again: moved files show up in their new genre folders
  toast("Записано в базу: " + done + (errors.length ? ". Ошибок: " + errors.length + " · " + errors.slice(0, 2).join(" · ") : "."), errors.length ? "warning" : "");
}

async function runFolderCleanNames() {
  // files of the DJ base are renamed by the app's own server: no browser folder permission is needed
  const viaServer = Boolean(folderView.fromIndex && djBaseConfigured());
  if (!viaServer && !await ensureFolderHandles()) return;
  const plan = planRenames(folderTargets().map(({ file }) => file), libraryNameDictionary());
  if (!plan.length) {
    toast("Названия уже чистые — менять нечего.");
    return;
  }
  if (!await confirmFolderPlan({
    title: "Чистка названий", summary: "Будет переименовано файлов: " + plan.length + ".",
    rows: plan.map(({ file, newName }) => [file.name, "→ " + newName]), applyLabel: "Переименовать",
    note: "Убираются номера и коды в начале, подчёркивания, повторы .aiff, сайты, Master / V1 / 24bit и другие служебные хвосты; буквы с акцентами (Ø, ú) становятся обычными. Метка Mixed In Key (- 9A - 125) остаётся. Содержимое файлов не меняется."
  })) return;
  let done = 0;
  const errors = [];
  for (const { file, newName } of plan) {
    try {
      if (viaServer && file.djEntry) {
        const previous = file.djEntry.path;
        const entry = await renameDjBaseFile(previous, newName);
        const position = djBase.files.findIndex((item) => item.path === previous);
        if (position >= 0) djBase.files[position] = entry;
        djBase.byPath?.delete(previous);
        djBase.byPath?.set(entry.path, entry);
        file.djEntry = entry;
        file.tags = viewTagsFromEntry(entry);
        file.handle = null;
      } else {
        file.handle = await renameFolderFile(file, newName);
      }
      file.name = newName;
      done += 1;
    } catch (error) {
      errors.push(file.name + ": " + error.message);
    }
  }
  folderView.files.sort((first, second) => first.name.localeCompare(second.name, undefined, { numeric: true }));
  folderView.selected = new Set();
  folderView.files.forEach((file) => { file.group = 0; });
  renderFolderView();
  void afterFolderWrite();
  toast("Переименовано: " + done + (errors.length ? ". Ошибок: " + errors.length + " · " + errors.slice(0, 2).join(" · ") : "."), errors.length ? "warning" : "");
}

async function writeFolderTags(buildValues, title, noteText) {
  const targets = folderTargets().filter(({ file }) => /\.mp3$/i.test(file.name));
  const prepared = targets.map(({ file }) => ({ file, values: buildValues(file) })).filter((item) => item.values);
  if (!prepared.length) {
    toast("Нет MP3-файлов, для которых можно записать теги.", "warning");
    return;
  }
  if (!await confirmFolderPlan({
    title, summary: "Теги будут записаны в MP3: " + prepared.length + ".", note: noteText, applyLabel: "Записать теги",
    rows: prepared.map(({ file, values }) => [file.name, Object.entries(values).map(([key, value]) => key + ": " + value).join(" · ")])
  })) return;
  let done = 0;
  const errors = [];
  for (const { file, values } of prepared) {
    try {
      await writeFileTags(file, values);
      done += 1;
    } catch (error) {
      errors.push(file.name + ": " + error.message);
    }
  }
  renderFolderView();
  toast("Теги записаны: " + done + (errors.length ? ". Ошибок: " + errors.length + " · " + errors.slice(0, 2).join(" · ") : "."), errors.length ? "warning" : "");
}

async function runFolderPlaylist() {
  if (!await ensureFolderHandles()) return;
  const files = folderTargets().map(({ file }) => file);
  if (!files.length) return;
  const playlistName = makeCleanFolderName(folderView.path.split("/").pop()) + ".m3u8";
  const members = files.map((file) => ({ artist: file.tags?.artist, title: file.tags?.title, fileName: file.name }));
  try {
    await writeIntoFolder(folderView.handle ?? files[0].dir, playlistName, new Blob([buildM3u8(members, (member) => member.fileName)], { type: "audio/x-mpegurl;charset=utf-8" }));
    toast("Плейлист «" + playlistName + "» записан в папку (" + files.length + " треков).");
  } catch (error) {
    toast("Не удалось записать плейлист: " + error.message, "error");
  }
}

// ---- Tags window: a tag editor over the files of the open library folder (tagsView), like Mixed In Key's tag editor ----
// A pending edit lives on the file as file.edits[field]; "" means "take this tag out of the file". Nothing reaches the disk before «Сохранить».
const TAG_FIELDS = ["artist", "title", "album", "genre", "year", "bpm", "key", "comment"];
const TAG_LABELS = { artist: "Артист", title: "Название", album: "Альбом", genre: "Жанр", year: "Год", bpm: "BPM", key: "Key", comment: "Комментарий" };
// Columns of the table: the person drags them into another order and drags their right edge to resize; both are remembered.
const TAG_COLUMNS = {
  name: { label: "Файл", width: 260 }, artist: { label: "Артист", width: 170 }, title: { label: "Название", width: 190 },
  album: { label: "Альбом", width: 140 }, genre: { label: "Жанр", width: 130 }, year: { label: "Год", width: 64 },
  bpm: { label: "BPM", width: 64 }, key: { label: "Key", width: 64 }, comment: { label: "Комментарий", width: 160 }, size: { label: "Размер", width: 80 }
};
const TAG_COLUMNS_STORAGE = "oa-engine.tags-columns";
const TAG_ROW_HEIGHT = 34; // every row is one line high, so only the rows in view are drawn
const tagsUi = { sort: "name", descending: false, shown: [], lastChecked: null, range: [0, 0], editing: null, saving: false, resizing: false, folderStale: false,
  cells: new Set(), undo: [] }; // cells: tags picked by dragging the mouse ("index|field"); undo: steps Ctrl+Z takes back

function loadTagColumns() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(TAG_COLUMNS_STORAGE) || "null");
  } catch {
    saved = null;
  }
  const known = Object.keys(TAG_COLUMNS);
  const order = Array.isArray(saved?.order) ? saved.order.filter((id) => known.includes(id)) : [];
  known.forEach((id) => { if (!order.includes(id)) order.push(id); });
  const widths = {};
  known.forEach((id) => {
    const width = Number(saved?.widths?.[id]);
    widths[id] = Number.isFinite(width) ? Math.min(900, Math.max(44, Math.round(width))) : TAG_COLUMNS[id].width;
  });
  return { order, widths };
}

let tagColumns = loadTagColumns();

function saveTagColumns() {
  try {
    localStorage.setItem(TAG_COLUMNS_STORAGE, JSON.stringify(tagColumns));
  } catch {
    // storage blocked: the layout simply is not remembered
  }
}

// ---- smart name cleaning: one dictionary of artist and remixer names per library tells where artists end in "A_B_Title" names ----
let nameDictionaryCache = { key: "", dictionary: null, names: new Map() };
function libraryNameDictionary() {
  const source = djBase.files.length ? djBase.files : (tagsView?.files ?? []);
  const key = (djBase.indexedAt || 0) + ":" + source.length + ":" + (djBase.files.length ? "" : tagsView?.path ?? "");
  if (nameDictionaryCache.key !== key) {
    const artists = source.map((item) => item.artist || item.tags?.artist).filter(Boolean);
    nameDictionaryCache = { key, dictionary: buildNameDictionary(source.map((item) => item.name), artists), names: new Map() };
  }
  return nameDictionaryCache.dictionary;
}

function cleanNameFor(name) {
  const dictionary = libraryNameDictionary();
  let cleaned = nameDictionaryCache.names.get(name);
  if (cleaned === undefined) {
    cleaned = suggestCleanName(name, dictionary);
    nameDictionaryCache.names.set(name, cleaned);
  }
  return cleaned;
}

const isMp3File = (file) => !file.readOnly && /\.mp3$/i.test(file.name);
const hasTagEdits = (file) => Boolean(file.edits && Object.keys(file.edits).length);
const tagValue = (file, field) => (file.edits && field in file.edits ? file.edits[field] : String(file.tags?.[field] ?? ""));
const editedFolderFiles = () => (tagsView ? tagsView.files.filter(hasTagEdits) : []);

function setTagEdit(file, field, value) {
  const text = String(value ?? "").trim();
  file.edits ??= {};
  if (text === String(file.tags?.[field] ?? "")) delete file.edits[field];
  else file.edits[field] = text;
}

// One step of the tags window that Ctrl+Z (or «Отменить шаг») takes back: the pending edits of each touched file as they were.
function rememberTagEdits(files) {
  const step = files.map((file) => ({ file, edits: file.edits ? { ...file.edits } : null }));
  if (!step.length) return;
  tagsUi.undo.push(step);
  if (tagsUi.undo.length > 100) tagsUi.undo.shift();
}

function undoTagEdit() {
  const step = tagsUi.undo.pop();
  if (!step) return false;
  tagsUi.editing?.(false);
  for (const { file, edits } of step) {
    if (edits) file.edits = edits;
    else delete file.edits;
  }
  renderTagsView();
  return true;
}

const tagCellKey = (index, field) => index + "|" + field;

function tagFileMatches(file, filter, query) {
  const genre = tagValue(file, "genre");
  if (filter === "missing" && tagValue(file, "artist") && tagValue(file, "title")) return false;
  if (filter === "nogenre" && genre) return false;
  if (filter === "mismatch" && (!genre || normalizeGenreFolder(file.folder.split("/").pop()).includes(normalizeGenreFolder(genre)))) return false;
  if (filter === "dirty" && cleanNameFor(file.name) === file.name) return false;
  if (filter === "edited" && !hasTagEdits(file)) return false;
  return !query || [file.name, ...TAG_FIELDS.map((field) => tagValue(file, field))].join(" ").toLowerCase().includes(query);
}

function tagCellClass(file, field, index) {
  return "tags-cell" + (file.edits && field in file.edits ? " is-edited" : "") + (isMp3File(file) ? "" : " is-locked")
    + (tagsUi.cells.has(tagCellKey(index, field)) ? " is-cell-selected" : "");
}

function tagCellInner(file, field) {
  const value = tagValue(file, field);
  // a tag marked for removal shows its old value struck through
  return file.edits?.[field] === "" ? "<s>" + escapeHtml(String(file.tags?.[field] ?? "")) + "</s>" : escapeHtml(value);
}

function tagsFolderValue() {
  if (!tagsView) return "";
  if (tagsView.native) return "native";
  if (tagsView.imported) return "imports";
  const { paths } = tagsView;
  if (paths.length === 1) return "folder:" + paths[0];
  if (paths.length === libraryFolders.length) return "*";
  for (const [family, folders] of groupLibraryFolders()) {
    if (folders.length === paths.length && folders.every((folder) => paths.includes(folder.path))) return "family:" + family;
  }
  return "";
}

function syncTagsFolderSelect() {
  const select = byId("tags-folder");
  const groups = groupLibraryFolders();
  const key = tracks.length + ":" + libraryFolders.map((folder) => folder.path).join("|");
  if (select.dataset.key !== key) {
    select.innerHTML = (desktopShell ? '<option value="" disabled>—</option><option value="browse">Выбери папку…</option>' : '<option value="">Выбери папку…</option>')
      + (tracks.some((track) => !track.djVirtual && track.fileName) ? '<option value="imports">' + escapeHtml(t("Список анализа")) + '</option>' : "")
      + (libraryFolders.length ? '<option value="*">Вся база (' + libraryFolders.length + ")</option>" : "")
      + Array.from(groups, ([family, folders]) => '<optgroup label="' + escapeHtml(family) + '">'
        + (folders.length > 1 ? '<option value="' + escapeHtml("family:" + family) + '">' + escapeHtml(family) + " · все поджанры</option>" : "")
        + folders.map((folder) => '<option value="' + escapeHtml("folder:" + folder.path) + '">' + escapeHtml(folder.path) + "</option>").join("")
        + "</optgroup>").join("");
    select.dataset.key = key;
    byId("tags-genre-list").innerHTML = genreTagSuggestions(libraryFolders.flatMap(folder => folder.name.split(" - ")))
      .map((genre) => '<option value="' + escapeHtml(genre) + '"></option>').join("");
  }
  select.querySelector('option[value="native"]')?.remove();
  if (tagsView?.native) select.add(new Option(tagsView.path, "native"));
  select.value = tagsFolderValue();
}

function updateTagsFooter() {
  const selected = tagsView?.selected.size ?? 0;
  const edited = editedFolderFiles().length;
  byId("tags-selection").textContent = t(selected ? selected + " отмечено" : "ничего не отмечено");
  if (!tagsUi.saving) byId("tags-pending").textContent = edited ? "Изменено файлов: " + edited : "";
  byId("tags-save").disabled = !edited || tagsUi.saving;
  byId("tags-discard").disabled = !edited || tagsUi.saving;
  byId("tags-undo").disabled = !tagsUi.undo.length || tagsUi.saving;
  byId("tags-bulk-note").textContent = selected
    ? "Изменится у отмеченных: " + selected + ". Пустое поле не меняется."
    : "Отметь треки галочками. Пустое поле не меняется.";
  const all = byId("tags-check-all");
  if (!all) return;
  all.checked = tagsUi.shown.length > 0 && tagsUi.shown.every((index) => tagsView.selected.has(index));
  all.indeterminate = !all.checked && tagsUi.shown.some((index) => tagsView?.selected.has(index));
}

function fitTagsTable() {
  fitFileColumns("tags-table-wrap", "tags-cols", tagColumns.widths, 68);
}

function renderTagsHead() {
  byId("tags-cols").innerHTML = '<col style="width:34px"><col style="width:34px">'
    + tagColumns.order.map((id) => '<col data-col="' + id + '" style="width:' + tagColumns.widths[id] + 'px">').join("");
  byId("tags-head").innerHTML = '<th class="check-cell"><input type="checkbox" id="tags-check-all" aria-label="Отметить все показанные"></th>'
    + '<th class="tags-play-cell"><span class="sr-only">Играть</span></th>'
    + tagColumns.order.map((id) => '<th data-tag-sort="' + id + '" data-col="' + id + '" draggable="true" title="Нажми — сортировка, перетащи — порядок, край — ширина">'
      + '<span class="tags-col-label">' + escapeHtml(TAG_COLUMNS[id].label) + '</span><span class="tags-col-resize" data-resize="' + id + '" aria-hidden="true"></span></th>').join("");
  fitTagsTable();
  markTagsSort();
}

function markTagsSort() {
  document.querySelectorAll("#tags-dialog th[data-tag-sort]").forEach((heading) => {
    const active = heading.dataset.tagSort === tagsUi.sort;
    heading.classList.toggle("is-sorted", active);
    heading.classList.toggle("is-descending", active && tagsUi.descending);
    if (active) heading.setAttribute("aria-sort", tagsUi.descending ? "descending" : "ascending");
    else heading.removeAttribute("aria-sort");
  });
}

function tagRowHtml(index) {
  const file = tagsView.files[index];
  const locked = !isMp3File(file);
  const selected = tagsView.selected.has(index);
  const cells = tagColumns.order.map((id) => {
    if (id === "name") {
      const suggestion = cleanNameFor(file.name);
      const hint = (tagsView.paths.length > 1 || tagsView.imported ? file.folder + "\n" : "") + file.name + (suggestion !== file.name ? "\n→ " + suggestion : "");
      return '<td class="tags-file" title="' + escapeHtml(hint) + '">' + (suggestion !== file.name ? '<span class="tags-dirty-dot" aria-hidden="true"></span>' : "")
        + escapeHtml(file.name) + "</td>";
    }
    if (id === "size") return '<td class="numeric-value">' + formatMegabytes(file.size) + "</td>";
    return '<td class="' + tagCellClass(file, id, index) + '" data-tag-field="' + id + '"'
      + (locked ? ' title="' + escapeHtml(file.readOnly ? "Только просмотр. Для записи перетащи исходный MP3 ещё раз." : "Теги можно менять только в MP3") + '"' : ' tabindex="0"') + ">" + tagCellInner(file, id) + "</td>";
  });
  return '<tr class="' + (selected ? "is-selected" : "") + '" data-tag-index="' + index + '">'
    + '<td class="check-cell"><input class="track-check" type="checkbox" data-tag-check="' + index + '"' + (selected ? " checked" : "")
    + ' aria-label="Отметить ' + escapeHtml(file.name) + '"></td>'
    + '<td class="tags-play-cell"><button class="row-play" data-tag-play="' + index + '" type="button" aria-label="Воспроизвести ' + escapeHtml(file.name)
    + '"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6z"/></svg></button></td>'
    + cells.join("") + "</tr>";
}

// Draws only the rows in view (plus a margin): a folder with thousands of files scrolls, resizes and checks without freezing.
function renderTagsRows(force = false) {
  const body = byId("tags-rows");
  if (!tagsView || !tagsUi.shown.length) {
    body.innerHTML = "";
    tagsUi.range = [0, 0];
    return;
  }
  const wrap = byId("tags-table-wrap");
  const total = tagsUi.shown.length;
  const first = Math.max(0, Math.floor(wrap.scrollTop / TAG_ROW_HEIGHT) - 15);
  const last = Math.min(total, first + Math.ceil((wrap.clientHeight || 800) / TAG_ROW_HEIGHT) + 30);
  if (!force && tagsUi.range[0] === first && tagsUi.range[1] === last) return;
  tagsUi.editing?.(true); // a cell being typed in is kept before its row is redrawn
  tagsUi.range = [first, last];
  const span = 2 + tagColumns.order.length;
  const spacer = (rows) => (rows ? '<tr class="tags-spacer" aria-hidden="true"><td colspan="' + span + '" style="height:' + rows * TAG_ROW_HEIGHT + 'px"></td></tr>' : "");
  body.innerHTML = spacer(first) + tagsUi.shown.slice(first, last).map(tagRowHtml).join("") + spacer(total - last);
}

function renderTagsView() {
  if (!byId("tags-dialog").open) return;
  syncTagsFolderSelect();
  const empty = byId("tags-empty");
  if (!tagsView) {
    tagsUi.shown = [];
    renderTagsRows(true);
    byId("tags-count").textContent = "";
    empty.hidden = false;
    const configured = Boolean(libraryDirectory) || djBaseConfigured();
    byId("tags-empty-title").textContent = configured ? "Выбери папку" : "База не указана";
    byId("tags-empty-text").textContent = configured
      ? "Сверху выбери жанровую папку библиотеки или всю базу."
      : "Укажи папку диджейской базы в «Настройках», и здесь появятся её файлы с тегами.";
    updateTagsFooter();
    return;
  }
  const { files } = tagsView;
  const query = byId("tags-search").value.trim().toLowerCase();
  const filter = byId("tags-filter").value;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const sortValue = (file) => (tagsUi.sort === "name" ? file.name : tagsUi.sort === "size" ? file.size : tagValue(file, tagsUi.sort));
  const shown = files.map((_, index) => index).filter((index) => tagFileMatches(files[index], filter, query));
  const keys = new Map(shown.map((index) => [index, sortValue(files[index])]));
  shown.sort((first, second) => {
    const a = keys.get(first);
    const b = keys.get(second);
    const order = typeof a === "number" ? a - b : collator.compare(a, b);
    return tagsUi.descending ? -order : order;
  });
  tagsUi.shown = shown;
  empty.hidden = shown.length > 0;
  byId("tags-empty-title").textContent = files.length ? "Ничего не найдено" : "В этой папке нет аудиофайлов";
  byId("tags-empty-text").textContent = files.length ? "Поменяй поиск или фильтр." : "Выбери другую папку сверху.";
  renderTagsRows(true);
  markTagsSort();
  byId("tags-count").textContent = shown.length === files.length ? files.length + " файлов" : shown.length + " из " + files.length;
  updateTagsFooter();
}

// Checkmarks change only the rows they touch; the folder list behind the window is redrawn once the window closes.
function refreshTagSelection() {
  byId("tags-rows").querySelectorAll("tr[data-tag-index]").forEach((row) => {
    const selected = tagsView.selected.has(Number(row.dataset.tagIndex));
    row.classList.toggle("is-selected", selected);
    const box = row.querySelector("[data-tag-check]");
    if (box) box.checked = selected;
  });
  tagsUi.folderStale = true;
  updateTagsFooter();
}

function paintTagCells() {
  byId("tags-rows").querySelectorAll(".tags-cell[data-tag-field]").forEach((cell) => {
    cell.classList.toggle("is-cell-selected", tagsUi.cells.has(tagCellKey(Number(cell.closest("tr").dataset.tagIndex), cell.dataset.tagField)));
  });
}

function startTagEdit(cell) {
  if (!tagsView || cell.classList.contains("is-locked") || cell.querySelector("input")) return;
  const index = Number(cell.closest("tr").dataset.tagIndex);
  const file = tagsView.files[index];
  const field = cell.dataset.tagField;
  if (!file) return;
  tagsUi.editing?.(true);
  const input = document.createElement("input");
  input.className = "tags-cell-input";
  input.value = tagValue(file, field);
  if (field === "genre") input.setAttribute("list", "tags-genre-list");
  cell.textContent = "";
  cell.append(input);
  input.focus();
  input.select();
  let finished = false;
  const finish = (save, step = 0) => {
    if (finished) return;
    finished = true;
    if (tagsUi.editing === finish) tagsUi.editing = null;
    if (save && input.value.trim() !== tagValue(file, field)) {
      rememberTagEdits([file]);
      setTagEdit(file, field, input.value);
    }
    cell.className = tagCellClass(file, field, index);
    cell.innerHTML = tagCellInner(file, field);
    updateTagsFooter();
    if (!step) {
      if (cell.isConnected && document.activeElement === input) cell.focus();
      return;
    }
    const cells = Array.from(byId("tags-rows").querySelectorAll(".tags-cell:not(.is-locked)"));
    const next = cells[cells.indexOf(cell) + step];
    if (next) startTagEdit(next);
    else cell.focus();
  };
  tagsUi.editing = finish;
  // typing already makes «Сохранить» available: a click on it keeps the cell's text first
  input.addEventListener("input", () => {
    byId("tags-save").disabled = tagsUi.saving;
    byId("tags-discard").disabled = tagsUi.saving;
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault(); // Esc cancels the edit, not the whole window
      event.stopPropagation();
      finish(false);
    } else if (event.key === "Tab") {
      event.preventDefault();
      finish(true, event.shiftKey ? -1 : 1);
    }
  });
  input.addEventListener("blur", () => finish(true));
}

async function chooseTagsFolder(value) {
  if (!value || value === tagsFolderValue()) return;
  const edited = editedFolderFiles().length;
  if (edited && !await confirmAction("Есть несохранённые правки тегов в " + edited + " файлах. Открыть другую папку без сохранения?", "Открыть без сохранения", { destructive: true })) {
    syncTagsFolderSelect();
    return;
  }
  if (value === "browse") {
    syncTagsFolderSelect();
    try {
      const rows = await window.pywebview.api.choose_tag_folder();
      if (!rows.length) return;
      const files = rows.map(row => ({...row, nativePath:row.sourcePath, folder:row.sourcePath.slice(0,row.sourcePath.lastIndexOf("/")),
        trackId:tracks.find(t => t.sourcePath === row.sourcePath)?.id}));
      tagsView = {native:true, path:rows[0].sourcePath.slice(0,-rows[0].relativePath.length-1).split("/").pop(),paths:[],files,selected:new Set()};
      tagsUi.cells = new Set();
      tagsUi.undo = [];
      byId("tags-table-wrap").scrollTop = 0;
      byId("tags-search").value = "";
      byId("tags-filter").value = "all";
      renderTagsView();
    } catch (e) { toast("Не удалось открыть папку: " + e.message, "error"); }
    return;
  }
  byId("tags-table-wrap").scrollTop = 0;
  tagsUi.cells = new Set();
  tagsUi.undo = [];
  const family = value.startsWith("family:") ? value.slice(7) : "";
  const paths = value === "*" ? libraryFolders.map((folder) => folder.path)
    : family ? (groupLibraryFolders().get(family) ?? []).map((folder) => folder.path) : [value.slice(7)];
  try {
    const view = value === "imports" ? analysisTags() : await buildFolderView(paths, value === "*" ? "Вся база" : family ? family + " · все поджанры" : undefined);
    if (view) tagsView = view;
  } catch (error) {
    toast("Не удалось открыть папку: " + error.message, "error");
  }
  renderTagsView();
}

function checkedTagFiles() {
  if (!tagsView) return [];
  return Array.from(tagsView.selected).sort((first, second) => first - second).map((index) => tagsView.files[index]).filter(Boolean);
}

function analysisTags() {
  const view = importedTagsView(tracks, selectedForSet, djBase.byPath, viewFileFromEntry);
  // Older imports have no ID3 snapshot. Show their filenames immediately.
  queueMicrotask(async () => {
    let pending = 0;
    await runConcurrentQueue(view.files.filter((file) => !file.tags), 3, async (file) => {
      if (tagsView !== view || !byId("tags-dialog").open) return;
      try {
        const source = file.handle ? await file.handle.getFile() : await loadTrackMedia(file.trackId);
        file.tags = await readMp3Tags(source);
      } catch { file.tags = {}; }
      if (++pending % 40 === 0 && tagsView === view && !tagsUi.editing) renderTagsView();
    });
    if (pending && tagsView === view && !tagsUi.editing) renderTagsView();
  });
  return view;
}

async function openTagsDialog() {
  const dialog = byId("tags-dialog");
  if (baseViewOpen()) pullBaseSelection();
  const from = folderView ?? (tagsView?.imported || tagsView?.native ? null : tagsView);
  tagsUi.cells = new Set();
  tagsUi.undo = [];
  byId("tags-search").value = "";
  byId("tags-filter").value = "all";
  byId("tags-table-wrap").scrollTop = 0;
  try {
    const view = !folderView && tracks.some((track) => !track.djVirtual && track.fileName)
      ? analysisTags() : from ? await buildFolderView(from.paths, from.path) : null;
    if (view && folderView) copyFolderSelection(folderView, view);
    tagsView = view;
  } catch (error) {
    tagsView = null;
    toast("Не удалось открыть папку: " + error.message, "error");
  }
  if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();
  renderTagsHead();
  renderTagsView();
  if (!tagsView && djBaseConfigured() && !libraryFolders.length) await loadDjBase();
  renderTagsView();
}

async function closeTagsDialog() {
  if (tagsUi.saving) {
    toast("Дождись окончания записи тегов.", "warning");
    return;
  }
  tagsUi.editing?.(true);
  const edited = editedFolderFiles();
  if (edited.length && !await confirmAction("Правки тегов в " + edited.length + " файлах не сохранены. Закрыть и отменить их?", "Закрыть без сохранения", { destructive: true })) return;
  edited.forEach((file) => { delete file.edits; });
  byId("tags-dialog").close();
}

// One file's tags go to the disk: files of the DJ base through the app's own server (no browser folder permission needed),
// files of a folder opened in the browser through its folder handle.
async function writeFileTags(file, values, remove = []) {
  if (file.djEntry && djBaseConfigured()) {
    const entry = await writeDjBaseTags(file.djEntry.path, values, remove);
    file.djEntry = entry;
    file.tags = viewTagsFromEntry(entry);
    file.size = entry.size;
    const position = djBase.files.findIndex((item) => item.path === entry.path);
    if (position >= 0) djBase.files[position] = entry;
    djBase.byPath?.set(entry.path, entry);
    return;
  }
  if (file.nativePath) {
    const info = await window.pywebview.api.reopen_audio_file(file.nativePath);
    const response = await fetch("/api/dj-base/native-tags", {method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({token:info.token, size:file.size, lastModified:file.lastModified, values, remove})});
    const saved = await response.json();
    if (!response.ok) throw new Error(saved.error);
    Object.assign(file,{tags:saved.tags,size:saved.size,lastModified:saved.lastModified});
    const track = tracks.find(t => t.id === file.trackId);
    if (track) {
      dropCachedMedia(track.id);
      Object.assign(track,{sourceTags:saved.tags,fileSize:saved.size,lastModified:saved.lastModified,importToken:saved.token});
      await saveTrack(track);
    }
    return;
  }
  if (!file.handle) throw new Error("нет доступа к файлу — выбери папку базы в настройках");
  const source = await file.handle.getFile();
  const result = await writeMp3Tags(source, values, { remove });
  if (!result.updated) throw new Error(result.reason || "теги этого файла нельзя безопасно переписать");
  const writer = await file.handle.createWritable();
  await writer.write(result.file);
  await writer.close();
  const fresh = await file.handle.getFile();
  file.size = fresh.size;
  file.tags = await readMp3Tags(fresh);
  const track = file.trackId && tracks.find((item) => item.id === file.trackId);
  if (track) {
    track.sourceTags = file.tags;
    track.fileSize = fresh.size;
    track.lastModified = fresh.lastModified;
    cacheTrackMedia(track.id, fresh);
    if (!track.linkedMedia) await persistRecord("media", { id: track.id, file: fresh });
    await saveTrack(track);
  }
}

async function saveTagEdits() {
  tagsUi.editing?.(true);
  const files = editedFolderFiles();
  if (!files.length || tagsUi.saving) return;
  if (!await confirmFolderPlan({
    title: "Запись тегов", summary: "Теги будут записаны в файлов: " + files.length + ".", applyLabel: "Записать теги",
    note: "Меняются только исправленные теги (подсвечены). Остальные теги, обложка и сам звук не трогаются.",
    rows: files.map((file) => [file.name, Object.entries(file.edits).map(([field, value]) => TAG_LABELS[field] + ": " + (value || "удалить")).join(" · ")])
  })) return;
  tagsUi.saving = true;
  updateTagsFooter();
  let done = 0;
  const errors = [];
  try {
    for (const [position, file] of files.entries()) {
      const number = position + 1;
      byId("tags-pending").textContent = "Запись тегов: " + number + " из " + files.length + "…";
      const values = Object.fromEntries(Object.entries(file.edits).filter(([, value]) => value));
      const remove = Object.keys(file.edits).filter((field) => !file.edits[field]);
      try {
        await writeFileTags(file, values, remove);
        delete file.edits; // a file that failed keeps its edits, so «Сохранить» can try it again
        done += 1;
      } catch (error) {
        errors.push(file.name + ": " + error.message);
      }
    }
  } finally {
    tagsUi.saving = false;
    tagsUi.folderStale = true;
    renderTagsView();
  }
  toast("Теги записаны: " + done + (errors.length ? ". Ошибок: " + errors.length + " · " + errors.slice(0, 2).join(" · ") : "."), errors.length ? "warning" : "");
}

function toggleFolderFilePlay(file) {
  if (file?.trackId) return void playTrackById(file.trackId);
  const entry = file?.djEntry;
  const current = entry ? tracks.find((track) => track.djBasePath === entry.path) : null;
  if (current && current.id === currentAudioId && !player.paused) void playTrackById(current.id); // pause
  else if (file) void playDjFile(file);
}

// ---- quick fixes over the checked MP3 files: they only prepare edits, «Сохранить» writes them ----
const SMALL_WORDS = new Set(["feat.", "ft.", "vs.", "vs", "x", "&", "and", "of", "the"]);
function titleCaseTag(text) {
  return String(text).split(" ").map((word, position) => {
    const lower = word.toLowerCase();
    if (position > 0 && SMALL_WORDS.has(lower)) return lower;
    if (word.length <= 4 && word === word.toUpperCase() && /[A-ZА-ЯЁ]/.test(word)) return word; // DJ, UK, MK, ABBA stay as written
    return lower.replace(/^(\(|\[)?(\p{L})/u, (_, bracket = "", letter) => bracket + letter.toUpperCase());
  }).join(" ");
}

function moveFeatToArtist(file) {
  const match = tagValue(file, "title").match(/\s*[([]?\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]]+?)\s*[)\]]?\s*$/i);
  if (!match) return null;
  const artist = tagValue(file, "artist");
  const guest = match[1].trim();
  return {
    title: tagValue(file, "title").slice(0, match.index).trim(),
    artist: artist.toLowerCase().includes(guest.toLowerCase()) ? artist : (artist ? artist + " feat. " + guest : guest)
  };
}

function applyQuickFix(change) {
  const chosen = checkedTagFiles();
  if (!chosen.length) {
    toast("Сначала отметь треки галочками.", "warning");
    return;
  }
  let changed = 0;
  rememberTagEdits(chosen.filter(isMp3File));
  for (const file of chosen.filter(isMp3File)) {
    const values = change(file);
    if (!values) continue;
    const before = JSON.stringify(file.edits ?? {});
    Object.entries(values).forEach(([field, value]) => setTagEdit(file, field, value));
    if (JSON.stringify(file.edits ?? {}) !== before) changed += 1;
  }
  if (!changed) tagsUi.undo.pop(); // nothing changed: no step to take back
  renderTagsRows(true);
  updateTagsFooter();
  toast(changed ? "Правки готовы для " + changed + " файлов. Нажми «Сохранить», чтобы записать их." : "У отмеченных треков менять нечего.", changed ? "" : "warning");
}

function wireTagsDialog() {
  const dialog = byId("tags-dialog");
  const wrap = byId("tags-table-wrap");
  const head = byId("tags-head");
  byId("open-tags").addEventListener("click", () => void openTagsDialog());
  byId("folder-open-tags").addEventListener("click", () => void openTagsDialog());
  byId("tags-close").addEventListener("click", () => void closeTagsDialog());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (tagsUi.cells.size) {
      tagsUi.cells = new Set();
      paintTagCells();
      return;
    }
    void closeTagsDialog();
  });
  dialog.addEventListener("close", async () => {
    const stale = tagsUi.folderStale;
    tagsUi.folderStale = false;
    if (!folderView) return;
    const same = tagsView && tagsView.paths.join("\n") === folderView.paths.join("\n");
    if (same) copyFolderSelection(tagsView, folderView);
    if (stale) {
      // the main list is built again from what is on disk now, with its ticks kept
      const ticks = folderView;
      await openFolderView(folderView.paths, folderView.path);
      if (folderView) copyFolderSelection(ticks, folderView);
    }
    if (baseViewOpen()) pushBaseSelection(); // ticks made in the tags window show in the table
    renderFolderView();
  });
  let scrollFrame = 0;
  const redrawSoon = () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      renderTagsRows();
    });
  };
  wrap.addEventListener("scroll", redrawSoon, { passive: true });
  new ResizeObserver(() => {
    fitTagsTable();
    redrawSoon();
  }).observe(wrap);
  byId("tags-folder").addEventListener("change", (event) => void chooseTagsFolder(event.target.value));
  let searchTimer = 0;
  byId("tags-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderTagsView, 120);
  });
  byId("tags-filter").addEventListener("change", renderTagsView);
  byId("tags-columns-reset").addEventListener("click", () => {
    try {
      localStorage.removeItem(TAG_COLUMNS_STORAGE);
    } catch {
      // nothing stored
    }
    tagColumns = loadTagColumns();
    renderTagsHead();
    renderTagsRows(true);
  });

  // header: click sorts, the right edge resizes, dragging a heading moves the column
  head.addEventListener("click", (event) => {
    if (tagsUi.resizing || event.target.closest(".tags-col-resize, input")) return;
    const heading = event.target.closest("[data-tag-sort]");
    if (!heading) return;
    tagsUi.descending = tagsUi.sort === heading.dataset.tagSort ? !tagsUi.descending : false;
    tagsUi.sort = heading.dataset.tagSort;
    renderTagsView();
  });
  head.addEventListener("change", (event) => {
    if (event.target.id !== "tags-check-all" || !tagsView) return;
    tagsUi.shown.forEach((index) => (event.target.checked ? tagsView.selected.add(index) : tagsView.selected.delete(index)));
    refreshTagSelection();
  });
  head.addEventListener("pointerdown", (event) => {
    const grip = event.target.closest("[data-resize]");
    if (!grip) return;
    event.preventDefault();
    event.stopPropagation();
    const id = grip.dataset.resize;
    const startX = event.clientX;
    const startWidth = tagColumns.widths[id];
    tagsUi.resizing = true;
    grip.setPointerCapture(event.pointerId);
    const move = (moveEvent) => {
      tagColumns.widths[id] = Math.min(900, Math.max(44, Math.round(startWidth + moveEvent.clientX - startX)));
      fitTagsTable();
    };
    const stop = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", stop);
      grip.removeEventListener("pointercancel", stop);
      saveTagColumns();
      setTimeout(() => { tagsUi.resizing = false; }, 0); // the click that ends a resize does not sort
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", stop);
    grip.addEventListener("pointercancel", stop);
  });
  let draggedColumn = "";
  const clearDropMarks = () => head.querySelectorAll(".drop-before, .drop-after, .is-dragging").forEach((cell) => cell.classList.remove("drop-before", "drop-after", "is-dragging"));
  head.addEventListener("dragstart", (event) => {
    const heading = event.target.closest?.("th[data-col]");
    if (!heading || tagsUi.resizing) {
      event.preventDefault();
      return;
    }
    draggedColumn = heading.dataset.col;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", draggedColumn);
    heading.classList.add("is-dragging");
  });
  head.addEventListener("dragover", (event) => {
    const heading = event.target.closest("th[data-col]");
    if (!draggedColumn || !heading) return;
    event.preventDefault();
    const box = heading.getBoundingClientRect();
    const after = event.clientX > box.left + box.width / 2;
    head.querySelectorAll(".drop-before, .drop-after").forEach((cell) => { if (cell !== heading) cell.classList.remove("drop-before", "drop-after"); });
    heading.classList.toggle("drop-after", after);
    heading.classList.toggle("drop-before", !after);
  });
  head.addEventListener("drop", (event) => {
    const heading = event.target.closest("th[data-col]");
    if (!draggedColumn || !heading) return;
    event.preventDefault();
    const target = heading.dataset.col;
    const after = heading.classList.contains("drop-after");
    if (target !== draggedColumn) {
      const order = tagColumns.order.filter((id) => id !== draggedColumn);
      order.splice(order.indexOf(target) + (after ? 1 : 0), 0, draggedColumn);
      tagColumns.order = order;
      saveTagColumns();
      renderTagsHead();
      renderTagsRows(true);
      updateTagsFooter();
    }
    draggedColumn = "";
    clearDropMarks();
  });
  head.addEventListener("dragend", () => {
    draggedColumn = "";
    clearDropMarks();
  });

  const rows = byId("tags-rows");
  // Drag the mouse over cells: a rectangle of tags is picked. Delete marks them for removal, Ctrl+Z takes it back.
  const cellAt = (x, y) => document.elementFromPoint(x, y)?.closest?.("#tags-rows .tags-cell:not(.is-locked)");
  const cellPlace = (cell) => ({ row: tagsUi.shown.indexOf(Number(cell.closest("tr").dataset.tagIndex)), col: tagColumns.order.indexOf(cell.dataset.tagField) });
  const pickRectangle = (from, to) => {
    tagsUi.cells = new Set();
    for (let row = Math.min(from.row, to.row); row <= Math.max(from.row, to.row); row += 1) {
      const index = tagsUi.shown[row];
      const file = tagsView.files[index];
      if (!file || !isMp3File(file)) continue;
      for (let column = Math.min(from.col, to.col); column <= Math.max(from.col, to.col); column += 1) {
        const field = tagColumns.order[column];
        if (TAG_FIELDS.includes(field)) tagsUi.cells.add(tagCellKey(index, field));
      }
    }
    paintTagCells();
  };
  let drag = null;
  let skipClick = false;
  let edgeScroll = 0;
  rows.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !tagsView) return;
    const cell = event.target.closest(".tags-cell:not(.is-locked)");
    if (!cell || cell.querySelector("input")) return;
    drag = { start: cellPlace(cell), x: event.clientX, y: event.clientY, active: false };
  });
  document.addEventListener("pointermove", (event) => {
    if (!drag) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return; // a click stays a click (it edits the cell)
      drag.active = true;
      tagsUi.editing?.(true);
      wrap.classList.add("is-cell-dragging");
    }
    event.preventDefault();
    drag.x = event.clientX;
    drag.y = event.clientY;
    const cell = cellAt(event.clientX, event.clientY);
    if (cell) pickRectangle(drag.start, cellPlace(cell));
    // near the top or bottom edge the list scrolls on by itself, so a long run of rows fits in one drag
    const box = wrap.getBoundingClientRect();
    const edge = event.clientY < box.top + 34 ? -1 : event.clientY > box.bottom - 24 ? 1 : 0;
    clearInterval(edgeScroll);
    if (edge) {
      edgeScroll = setInterval(() => {
        if (!drag) return;
        wrap.scrollTop += edge * 18;
        renderTagsRows();
        const next = cellAt(drag.x, drag.y);
        if (next) pickRectangle(drag.start, cellPlace(next));
      }, 30);
    }
  });
  document.addEventListener("pointerup", () => {
    if (!drag) return;
    clearInterval(edgeScroll);
    if (drag.active) skipClick = true; // the click that ends a drag does not open the cell for editing
    drag = null;
    wrap.classList.remove("is-cell-dragging");
  });
  const deletePickedCells = () => {
    const targets = [...tagsUi.cells].map((key) => {
      const [index, field] = key.split("|");
      return { file: tagsView?.files[Number(index)], field };
    }).filter(({ file, field }) => file && isMp3File(file) && (tagValue(file, field) || file.tags?.[field]));
    tagsUi.cells = new Set();
    if (!targets.length) {
      paintTagCells();
      return;
    }
    rememberTagEdits([...new Set(targets.map(({ file }) => file))]);
    targets.forEach(({ file, field }) => setTagEdit(file, field, ""));
    renderTagsView();
    toast("Помечено на удаление тегов: " + targets.length + ". Ctrl+Z — отменить, «Сохранить» — записать в файлы.");
  };
  dialog.addEventListener("keydown", (event) => {
    if (event.target.closest?.("input, textarea, select")) return; // a field being typed in keeps its own Delete and Ctrl+Z
    if ((event.key === "Delete" || event.key === "Backspace") && tagsUi.cells.size) {
      event.preventDefault();
      deletePickedCells();
    } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.code === "KeyZ") { // the Z key in any keyboard layout
      event.preventDefault();
      undoTagEdit();
    }
  });
  byId("tags-undo").addEventListener("click", () => undoTagEdit());
  rows.addEventListener("click", (event) => {
    if (skipClick) {
      skipClick = false;
      return;
    }
    if (!tagsView) return;
    const box = event.target.closest("[data-tag-check]");
    if (box) {
      const index = Number(box.dataset.tagCheck);
      const from = tagsUi.shown.indexOf(tagsUi.lastChecked);
      const to = tagsUi.shown.indexOf(index);
      // Shift + click marks the whole range, like in a file manager
      const range = event.shiftKey && from >= 0 && to >= 0 ? tagsUi.shown.slice(Math.min(from, to), Math.max(from, to) + 1) : [index];
      range.forEach((item) => (box.checked ? tagsView.selected.add(item) : tagsView.selected.delete(item)));
      tagsUi.lastChecked = index;
      refreshTagSelection();
      return;
    }
    const play = event.target.closest("[data-tag-play]");
    if (play) {
      toggleFolderFilePlay(tagsView.files[Number(play.dataset.tagPlay)]);
      return;
    }
    const cell = event.target.closest(".tags-cell");
    if (cell && tagsUi.cells.size) {
      tagsUi.cells = new Set(); // a plain click lets go of the picked cells
      paintTagCells();
    }
    if (cell && !event.target.closest("input")) startTagEdit(cell);
  });
  rows.addEventListener("keydown", (event) => {
    const cell = event.target.closest?.(".tags-cell");
    if (cell && event.target === cell && (event.key === "Enter" || event.key === "F2")) {
      event.preventDefault();
      startTagEdit(cell);
    }
  });
  byId("tags-select-shown").addEventListener("click", () => {
    if (!tagsView) return;
    tagsUi.shown.forEach((index) => tagsView.selected.add(index));
    refreshTagSelection();
  });
  byId("tags-clear-selection").addEventListener("click", () => {
    if (!tagsView) return;
    tagsView.selected = new Set();
    refreshTagSelection();
  });
  const chosenMp3 = () => {
    const chosen = checkedTagFiles();
    if (!chosen.length) toast("Сначала отметь треки галочками.", "warning");
    const editable = chosen.filter(isMp3File);
    if (chosen.length && !editable.length) toast("Теги можно менять только в MP3. Откройте исходную папку.", "warning");
    return editable;
  };
  byId("tags-bulk-apply").addEventListener("click", () => {
    const inputs = ["artist", "album", "genre", "year", "comment"].map((field) => [field, byId("tags-bulk-" + field)]);
    const values = inputs.filter(([, input]) => input.value.trim());
    if (!values.length) {
      toast("Заполни хотя бы одно поле.", "warning");
      return;
    }
    const files = chosenMp3();
    if (!files.length) return;
    rememberTagEdits(files);
    files.forEach((file) => values.forEach(([field, input]) => setTagEdit(file, field, input.value)));
    inputs.forEach(([, input]) => { input.value = ""; });
    const skipped = checkedTagFiles().length - files.length;
    renderTagsView();
    toast("Правки готовы для " + files.length + " файлов. Нажми «Сохранить», чтобы записать их." + (skipped ? " Не MP3 пропущено: " + skipped + "." : ""));
  });
  byId("tags-replace-apply").addEventListener("click", () => {
    const find = byId("tags-replace-find").value;
    if (!find) {
      toast("Впиши, что искать.", "warning");
      return;
    }
    const replacement = byId("tags-replace-with").value;
    const scope = byId("tags-replace-field").value;
    const fields = scope === "*" ? ["artist", "title", "album", "genre", "comment"] : [scope];
    const pattern = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    applyQuickFix((file) => Object.fromEntries(fields.map((field) => [field, tagValue(file, field).replace(pattern, replacement).replace(/\s+/g, " ").trim()])));
  });
  byId("tags-fix-case").addEventListener("click", () => applyQuickFix((file) => Object.fromEntries(
    ["artist", "title", "album"].map((field) => [field, titleCaseTag(tagValue(file, field))]))));
  byId("tags-fix-spaces").addEventListener("click", () => applyQuickFix((file) => Object.fromEntries(
    TAG_FIELDS.map((field) => [field, tagValue(file, field).replace(/\s+/g, " ").trim()]))));
  byId("tags-fix-swap").addEventListener("click", () => applyQuickFix((file) => ({ artist: tagValue(file, "title"), title: tagValue(file, "artist") })));
  byId("tags-fix-feat").addEventListener("click", () => applyQuickFix(moveFeatToArtist));
  byId("tags-remove-apply").addEventListener("click", () => {
    const field = byId("tags-remove-field").value;
    const files = chosenMp3().filter((file) => tagValue(file, field) || file.tags?.[field]);
    if (!files.length) {
      if (tagsView?.selected.size) toast("У отмеченных MP3 этого тега нет.", "warning");
      return;
    }
    rememberTagEdits(files);
    files.forEach((file) => setTagEdit(file, field, ""));
    renderTagsView();
    toast("Тег «" + TAG_LABELS[field] + "» помечен на удаление у " + files.length + " файлов. Нажми «Сохранить».");
  });
  byId("tags-discard").addEventListener("click", () => {
    tagsUi.editing?.(false);
    rememberTagEdits(editedFolderFiles());
    editedFolderFiles().forEach((file) => { delete file.edits; });
    renderTagsView();
  });
  // pointerdown keeps the cell being typed in before the click lands on a button that was still disabled
  byId("tags-save").parentElement.addEventListener("pointerdown", () => tagsUi.editing?.(true));
  byId("tags-save").addEventListener("click", async () => {
    try {
      await saveTagEdits();
      tagsUi.undo = []; // written into the files: the steps before it are history now
      updateTagsFooter();
    } catch (error) {
      toast("Теги не записаны: " + error.message, "error");
    }
  });
}

// The header and the player dock change height (window width, wrapped controls): their real heights go to CSS,
// so the work area fills the window down to the player with no empty strip between them.
function fitWorkspaceToPlayer() {
  const root = document.documentElement;
  const header = document.querySelector(".case-header");
  const dock = byId("player-dock");
  const measure = () => {
    if (header) root.style.setProperty("--header-height", header.getBoundingClientRect().height + "px");
    if (dock) root.style.setProperty("--player-dock-height", dock.getBoundingClientRect().height + "px");
  };
  measure();
  const observer = new ResizeObserver(measure);
  [header, dock].filter(Boolean).forEach((element) => observer.observe(element));
}

// ---- Settings: the DJ database folder and the export block ----
function wireSettings() {
  const dialog = byId("settings-dialog");
  // The export block (choose the folder to write into, export, delete originals) lives in the settings now.
  const exportBlock = document.querySelector(".destination-step");
  if (exportBlock) byId("settings-export-host").append(exportBlock);
  const rekordboxBlock = document.querySelector(".rekordbox-step");
  if (rekordboxBlock) byId("settings-export-host").append(rekordboxBlock);
  byId("open-settings").addEventListener("click", () => {
    updateDjBaseStatus();
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
  });
  byId("settings-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  const input = byId("dj-base-path");
  input.addEventListener("keydown", (event) => { if (event.key === "Enter") void applyDjBasePath(input.value); });
  byId("dj-base-apply").addEventListener("click", () => applyDjBasePath(input.value));
  byId("dj-base-clear").addEventListener("click", () => applyDjBasePath(""));
  byId("dj-base-rescan").addEventListener("click", () => loadDjBase({ force: true, showResult: true }));
  byId("dj-base-choose").addEventListener("click", async () => {
    const api = window.pywebview?.api;
    if (desktopShell && typeof api?.choose_output_folder === "function") {
      try {
        const folder = await api.choose_output_folder();
        if (folder) {
          input.value = folder;
          await applyDjBasePath(folder);
        }
      } catch (error) {
        toast("Не удалось выбрать папку: " + error.message, "error");
      }
      return;
    }
    toast("В браузере впиши путь к папке вручную и нажми «Применить».", "warning");
    input.focus();
  });
  updateDjBaseStatus();
}

function wireFolderView() {
  const guard = (action) => async () => {
    if (!folderView) {
      toast("Сначала выбери папку библиотеки.", "warning");
      return;
    }
    try {
      await action();
    } catch (error) {
      toast("Операция не выполнена: " + error.message, "error");
    }
  };
  byId("folder-clean-names").addEventListener("click", guard(runFolderCleanNames));
  byId("folder-tags-genre").addEventListener("click", guard(() => writeFolderTags(
    (file) => ({ genre: file.folder.split("/").pop() }), "Жанр папки → теги", "В тег жанра каждого файла будет записано название его папки."
  )));
  byId("folder-tags-name").addEventListener("click", guard(() => writeFolderTags((file) => {
    const parsed = parseCleanName(file.name, libraryNameDictionary());
    const values = {};
    if (parsed.artist && !file.tags?.artist) values.artist = parsed.artist;
    if (parsed.title && !file.tags?.title) values.title = parsed.title;
    return Object.keys(values).length ? values : null;
  }, "Имя файла → теги", "Заполняются только пустые теги артиста и названия; уже заполненные не трогаются.")));
  byId("folder-playlist").addEventListener("click", guard(runFolderPlaylist));
  byId("folder-refresh").addEventListener("click", guard(async () => {
    if (folderView.fromIndex) await loadDjBase({ showResult: true });
    await openFolderView(folderView.paths, folderView.path);
  }));
  byId("folder-scan-now").addEventListener("click", guard(() => addDjFilesToQueue({ scanNow: true })));
  byId("folder-add-queue").addEventListener("click", guard(() => addDjFilesToQueue()));
  byId("apply-base-button").addEventListener("click", guard(applyScanToBase));
  byId("folder-rows").addEventListener("click", (event) => {
    const play = event.target.closest("[data-folder-play]");
    if (!play || !folderView) return;
    toggleFolderFilePlay(folderView.files[Number(play.dataset.folderPlay)]);
  });
  byId("folder-rows").addEventListener("dblclick", (event) => {
    if (event.target.closest("input, button, a") || !folderView) return;
    const row = event.target.closest("[data-folder-index]");
    const file = row ? folderView.files[Number(row.dataset.folderIndex)] : null;
    if (file) void playDjFile(file);
  });
  byId("folder-select-all").addEventListener("click", () => {
    if (!folderView) return;
    folderView.selected = new Set(folderView.files.map((_, index) => index));
    renderFolderView();
  });
  byId("folder-clear-selection").addEventListener("click", () => {
    if (!folderView) return;
    folderView.selected = new Set();
    renderFolderView();
  });
  byId("folder-rows").addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-folder-check]");
    if (!checkbox || !folderView) return;
    const index = Number(checkbox.dataset.folderCheck);
    if (checkbox.checked) folderView.selected.add(index);
    else folderView.selected.delete(index);
    byId("folder-selection").textContent = t(folderView.selected.size ? folderView.selected.size + " отмечено" : "ничего не отмечено");
    syncFolderCheckAll();
    renderWorkflow();
  });
  wireFolderColumns();
  const closeConfirm = (value) => () => byId("folder-confirm-dialog").close(value);
  byId("folder-confirm-apply").addEventListener("click", closeConfirm("confirm"));
  byId("folder-confirm-cancel").addEventListener("click", closeConfirm("cancel"));
  byId("folder-confirm-close").addEventListener("click", closeConfirm("cancel"));
}

function setActiveFilter(filter, { fromShelf = false } = {}) {
  activeFilter = filter;
  const folder = fromShelf && filter.startsWith("genre:") && (libraryDirectory || djBaseConfigured())
    ? libraryFolders.find((item) => "genre:" + normalizeGenreFolder(item.path) === filter)
    : null;
  const familyFolders = fromShelf && filter.startsWith("family:") && (libraryDirectory || djBaseConfigured()) ? groupLibraryFolders().get(filter.slice(7)) : null;
  if (folder) openGenreFamily = getGenreFamily(folder.name.split(" - ")[0]);
  if (familyFolders) openGenreFamily = filter.slice(7);
  // the «Жанры» heading itself: every genre folder in one list
  const allFolders = filter === "genres" && (libraryDirectory || djBaseConfigured()) && libraryFolders.length ? libraryFolders : null;
  if (folder) void openFolderView(folder.path);
  else if (familyFolders) void openFolderView(familyFolders.map((item) => item.path), filter.slice(7) + " · все поджанры");
  else if (allFolders) void openFolderView(allFolders.map((item) => item.path), "Все жанры");
  else closeFolderView();
  render();
}

function handleLibraryClick(event) {
  const spectrumButton = event.target.closest("[data-open-spectrum]");
  if (spectrumButton) {
    event.preventDefault();
    event.stopPropagation();
    const track = tracks.find((item) => item.id === spectrumButton.dataset.openSpectrum);
    if (track) spectrumView.open(track);
    return;
  }
  const tempoButton = event.target.closest("[data-tempo-track]");
  if (tempoButton) {
    event.preventDefault();
    event.stopPropagation();
    void changeTrackTempo(tempoButton.dataset.tempoTrack, Number(tempoButton.dataset.tempoFactor));
    return;
  }
  const contextButton = event.target.closest("[data-track-menu]");
  if (contextButton) {
    event.preventDefault();
    event.stopPropagation();
    const bounds = contextButton.getBoundingClientRect();
    openTrackContextMenu(contextButton.dataset.trackMenu, bounds.left, bounds.bottom);
    return;
  }
  const familyToggle = event.target.closest("[data-genre-toggle]");
  if (familyToggle) {
    openGenreFamily = openGenreFamily === familyToggle.dataset.genreToggle ? null : familyToggle.dataset.genreToggle;
    render();
    return;
  }
  const filterButton = event.target.closest("[data-filter]");
  if (filterButton) {
    setActiveFilter(filterButton.dataset.filter, { fromShelf: filterButton.classList.contains("genre-item") });
    return;
  }
  const playlistButton = event.target.closest("[data-playlist]");
  if (playlistButton) {
    setActiveFilter("playlist:" + playlistButton.dataset.playlist);
    return;
  }
  const summaryGenre = event.target.closest("[data-genre]");
  if (summaryGenre) {
    setActiveFilter("genre:" + normalizeGenreFolder(summaryGenre.dataset.genre));
    return;
  }
  const alternative = event.target.closest("[data-alternative]");
  if (alternative) {
    const track = selectedTrack();
    const selectedGenre = alternative.dataset.alternative;
    const secondary = alternative.hasAttribute("data-alternative-secondary")
      ? alternative.dataset.alternativeSecondary
      : track?.genreSecondary === selectedGenre ? track.genre : track?.genreSecondary;
    setTrackGenre(track, selectedGenre, secondary);
    return;
  }
  const transition = event.target.closest("[data-transition]");
  if (transition) {
    selectTrack(transition.dataset.transition);
    return;
  }
  const playButton = event.target.closest("[data-play-track]");
  if (playButton) {
    event.stopPropagation();
    playTrackById(playButton.dataset.playTrack);
    return;
  }
}

async function runLocalScannerJob(track, file, tasks, signal, progressCeiling, { updateProgress = true } = {}) {
  let audioId = "";
  let scannerJobId = "";
  try {
    throwIfAnalysisAborted(signal);
    if (updateProgress) {
      updateTrackAnalysisProgress(track, track.analysisProgress?.value || 1, "Передаю аудио локальному Scanner Engine", "active", progressCeiling);
    }
    // a track linked to its file on disk: the server copies the file itself, the audio never passes through the window's memory
    // (sending every scanned file through the page made the window run out of memory on a long scan)
    let uploadResponse = file?.linkedToken
      ? await fetchLocal("/api/scanner/audio", { method: "POST", headers: { "X-Import-Token": file.linkedToken }, signal })
      : null;
    if (!uploadResponse?.ok) {
      if (file?.linkedToken) file = await loadTrackMedia(track.id); // the token ran out: read the file the slow way (renews the token)
      if (!file) throw new Error("Файл не найден на диске.");
      uploadResponse = await fetchLocal("/api/scanner/audio", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
        signal
      });
    }
    const upload = await uploadResponse.json().catch(() => ({}));
    throwIfAnalysisAborted(signal);
    if (!uploadResponse.ok) throw new Error(upload.error || "Не удалось безопасно передать аудио Scanner Engine.");
    audioId = String(upload.audio_id || "");
    if (!/^[0-9a-f]{32}$/.test(audioId)) throw new Error("Scanner Engine не выдал ID временного аудиофайла.");
    const taxonomy = tasks.includes("genre")
      ? GENRE_ANALYSIS_TAXONOMY.map(({ name, prompt, family }) => ({ name, prompt, family }))
      : [];
    const submitResponse = await fetchLocal("/api/scanner/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        mode: "local",
        audio_id: audioId,
        filename: track.fileName,
        tasks,
        taxonomy,
        compute_mode: selectedComputeMode(),
        cpu_budget: selectedCpuThreads(),
        cpu_threads: Math.max(1, Math.floor(selectedCpuThreads() / scanParallelism))
      })
    });
    const accepted = await submitResponse.json().catch(() => ({}));
    throwIfAnalysisAborted(signal);
    if (!submitResponse.ok) throw new Error(accepted.error || "Scanner Engine отклонил локальный анализ.");
    scannerJobId = String(accepted.job_id || "");
    if (!scannerJobId) throw new Error("Scanner Engine не вернул ID задания.");
    let eventCursor = 0;
    while (true) {
      throwIfAnalysisAborted(signal);
      const statusResponse = await fetchLocal("/api/scanner/jobs/" + encodeURIComponent(scannerJobId) + "?after=" + eventCursor, {
        cache: "no-store",
        signal
      });
      const snapshot = await statusResponse.json().catch(() => ({}));
      throwIfAnalysisAborted(signal);
      if (!statusResponse.ok) throw new Error(snapshot.error || "Scanner Engine вернул HTTP " + statusResponse.status);
      for (const event of snapshot.events || []) {
        eventCursor = Math.max(eventCursor, Number(event.event_id) || 0);
        if (event.type !== "progress_update") continue;
        const enginePercent = Math.max(0, Math.min(95, Number(event.percent) || 0));
        if (updateProgress) {
          const displayProgress = Math.max(track.analysisProgress?.value || 0, enginePercent / 95 * progressCeiling);
          const label = event.label || "Локальный анализ в Scanner Engine";
          updateTrackAnalysisProgress(track, displayProgress, label, "active", progressCeiling);
          if (queueProgress.currentTrackId === track.id) {
            queueProgress.currentLabel = label;
            elements.queueProgressCurrent.textContent = (track.title || track.fileName) + " · " + label;
          }
          updateTrackStatusCell(track);
          renderWorkflow();
        }
      }
      if (snapshot.status === "completed") {
        if (!snapshot.result || typeof snapshot.result !== "object") throw new Error("Scanner Engine завершил задачу без локальных результатов.");
        return snapshot.result;
      }
      if (snapshot.status === "failed") throw new Error(snapshot.error || "Scanner Engine не смог обработать этот трек.");
      if (snapshot.status === "cancelled") throw createAnalysisAbortError();
      await waitForAnalysisOrAbort(new Promise((resolve) => window.setTimeout(resolve, 150)), signal);
    }
  } catch (error) {
    if (scannerJobId) {
      void fetch("/api/scanner/jobs/" + encodeURIComponent(scannerJobId), { method: "DELETE", cache: "no-store" }).catch(() => {});
    }
    throw error;
  } finally {
    if (audioId) {
      void fetch("/api/scanner/audio/" + encodeURIComponent(audioId), { method: "DELETE", cache: "no-store" }).catch(() => {});
    }
  }
}

async function processSelectedTasks(track, selectedTasks, signal = null) {
  throwIfAnalysisAborted(signal);
  const tasks = pendingAnalysisTasks(track, selectedTasks);
  if (!tasks.length) return true;
  let file = null;
  let mediaReadError = null;
  const trackAnalysisStarted = performance.now();
  const progressCeiling = 95;
  track.analysisPerformance = {};
  const audioTasks = tasks.filter((task) => TRACK_AUDIO_TASKS.includes(task));
  track.analysisTasks ??= {};
  track.analysisStatus = "analyzing";
  track.currentTask = tasks.map((task) => TASK_LABELS[task]).join(" · ") || "Сверка метаданных";
  updateTrackStatusCell(track);
  if (queueProgress.currentTrackId === track.id) queueProgress.currentLabel = track.currentTask;
  track.analysisError = "";
  track.activeTaskCount = Math.max(1, tasks.length);
  track.analysisProgress = null;
  updateTrackAnalysisProgress(track, 1, "Подготовка анализа", "active", progressCeiling);
  let failed = false;
  let context = null;
  let audioBuffer = null;

  const markTask = (task, state) => {
    track.analysisTasks[task] = state;
    const finishedCount = tasks.filter((candidate) => ["done", "error"].includes(track.analysisTasks[candidate])).length;
    updateTrackAnalysisProgress(track, (finishedCount / Math.max(1, tasks.length)) * progressCeiling, TASK_LABELS[task] + (state === "done" ? " · готово" : " · ошибка"), state === "error" ? "error" : "active", progressCeiling);
  };
  const setTask = (task) => {
    track.currentTask = TASK_LABELS[task];
    track.activeTaskIndex = Math.max(0, tasks.indexOf(task));
    track.activeTaskCount = Math.max(1, tasks.length);
    updateTrackAnalysisProgress(track, progressForTask(track.activeTaskIndex, track.activeTaskCount, .02, progressCeiling), TASK_LABELS[task], "active", progressCeiling);
    updateTrackStatusCell(track);
    if (queueProgress.currentTrackId === track.id) queueProgress.currentLabel = track.currentTask;
  };

  try {
    if (tasks.includes("name")) {
      setTask("name");
      track.cleanedName = cleanTrackName(track) || track.fileName.replace(/\.[a-z0-9]{2,5}$/i, "");
      markTask("name", "done");
    }

    const audioTasksToRun = [];
    for (const task of audioTasks) {
      throwIfAnalysisAborted(signal);
      if (task === "genre" && (!analysisSourcePreferences.local || track.isAcapella)) continue; // a vocal-only track has no beat/groove for the audio model to judge
      const hasManualValue = track.metadataEdited && ((task === "bpm" && Number.isFinite(track.bpm))
        || (task === "key" && Boolean(track.key || track.camelot)));
      if (hasManualValue) markTask(task, "done");
      else audioTasksToRun.push(task);
    }

    if (audioTasksToRun.length) {
      try {
        if (track.linkedMedia && !track.importToken) await renewLinkedToken(track);
        file = track.linkedMedia && track.importToken && mediaFileIds.has(track.id) ? { linkedToken: track.importToken } : await loadTrackMedia(track.id);
      } catch (error) {
        mediaReadError = error;
      }
    }

    if (audioTasksToRun.length && !file) {
      failed = true;
      for (const task of audioTasksToRun) markTask(task, "error");
      track.analysisError = mediaReadError
        ? "Не удалось прочитать аудиофайл из локального хранилища: " + mediaReadError.message
        : "Файл не найден в локальном хранилище. Импортируй его снова.";
      audioTasksToRun.splice(0, audioTasksToRun.length);
      toast(track.analysisError, "error");
    } else if (audioTasksToRun.length) {
      try {
        const localResult = await runLocalScannerJob(track, file, audioTasksToRun, signal, progressCeiling);
        throwIfAnalysisAborted(signal);
        track.duration = Number(localResult.duration) || track.duration;
        track.waveform = Array.isArray(localResult.waveform) ? localResult.waveform : [];
        track.waveformBands = Array.isArray(localResult.waveformBands) ? localResult.waveformBands : [];
        track.waveformError = "";
        track.analysisPerformance = { ...track.analysisPerformance, ...(localResult.performance || {}) };
        track.audioFingerprint = localResult.fingerprint || track.audioFingerprint || "";
        if (audioTasksToRun.some((task) => ["bpm", "key", "energy"].includes(task))) track.dspAnalyzedAt = Date.now();
        if (audioTasksToRun.includes("bpm")) {
          const tempo = localResult.bpm;
          if (tempo?.bpm) {
            track.bpm = tempo.bpm;
            track.analysisEvidence ??= {};
            track.analysisEvidence.bpm = { value: tempo.bpm, confidence: tempo.confidence };
          }
        }
        if (audioTasksToRun.includes("key")) {
          const key = localResult.key;
          if (key?.key) {
            track.key = key.key;
            track.camelot = key.camelot;
            track.localKeys = localKeyOptions(key);
            applyLocalKeyForGenre(track);
            track.analysisEvidence ??= {};
            track.analysisEvidence.key = { value: key.camelot || key.key, confidence: key.confidence };
          }
        }
        if (audioTasksToRun.includes("energy") && localResult.energy) {
          track.energy = localResult.energy.value;
          track.energyLabel = localResult.energy.label;
        }
        if (audioTasksToRun.includes("cues")) {
          track.autoCues = mergeAutoCues(track.autoCues, localResult.cues);
        }
        if (audioTasksToRun.includes("genre")) {
          if (!localResult.genreResult) throw new Error("Scanner Engine не вернул жанровую классификацию.");
          const genreResult = await analyzeGenreWithMemory(track, {
            fingerprint: localResult.fingerprint || "",
            genreResult: localResult.genreResult
          }, signal, progressCeiling);
          track.analysisPerformance.genreMs = localResult.performance?.genreMs ?? genreResult.performance?.totalMs ?? 0;
          lastGenreExecutionProvider = genreResult.executionProvider || "";
          saveGenreAnalysisEvidence(track, genreResult);
          syncComputeThreads();
        }
        for (const task of audioTasksToRun) markTask(task, "done");
        drawRowWaveforms(track.id);
        drawDockWaveform(selectedTrack());
        scheduleRender();
        audioTasksToRun.splice(0, audioTasksToRun.length);
      } catch (error) {
        if (isAnalysisAbortError(error, signal)) throw error;
        failed = true;
        for (const task of audioTasksToRun) markTask(task, "error");
        track.analysisError = "Scanner Engine не смог локально обработать трек. " + error.message;
        toast("Ошибка локального анализа " + track.fileName + ": " + error.message, "error");
        audioTasksToRun.splice(0, audioTasksToRun.length);
      }
    }

    if (audioBuffer) {
      const needsSignal = audioTasksToRun.some((task) => ["bpm", "key", "energy"].includes(task));
      const needsGenre = audioTasksToRun.includes("genre");
      const signalTasks = audioTasksToRun.filter((task) => ["bpm", "key", "energy"].includes(task));
      let measurements = null;
      let analysis = null;
      let preparedAnalysis = null;
      let genreInference = null;
      let genreInferenceStarted = null;
      let measurementError = null;
      if (needsSignal || needsGenre) {
        const measurementStarted = performance.now();
        try {
          const measurementTasks = [...signalTasks, "waveform", ...(needsGenre ? ["fingerprint"] : [])];
          measurements = await runAudioBufferMeasurements(audioBuffer, 11025, measurementTasks, (progress) => {
            if (!signalTasks.length) return;
            const fraction = Math.max(0, Math.min(1, Number(progress.progress) / 100));
            const taskIndex = tasks.indexOf(progress.task);
            const percent = progressForTask(taskIndex, tasks.length, .15 + .85 * fraction, progressCeiling);
            const label = TASK_LABELS[progress.task] || "Локальный сигнал";
            updateTrackAnalysisProgress(track, percent, label, "active", progressCeiling);
            if (queueProgress.currentTrackId === track.id) {
              queueProgress.currentLabel = label;
              elements.queueProgressCurrent.textContent = (track.title || track.fileName) + " · " + label;
            }
          }, signal, (prepared) => {
            preparedAnalysis = prepared;
            if (needsGenre && (selectedCpuThreads() > 1 || genreModelUsesGpu())) {
              genreInferenceStarted = performance.now();
              genreInference = analyzeGenreWithMemory(track, prepared, signal, progressCeiling)
                .then((result) => ({ result }), (error) => ({ error }));
            }
          });
          throwIfAnalysisAborted(signal);
          analysis = {
            samples: measurements.samples,
            sampleRate: measurements.sampleRate,
            duration: measurements.duration,
            fingerprint: measurements.fingerprint || ""
          };
          track.waveform = measurements.waveform;
          track.waveformBands = measurements.waveformBands;
          track.waveformError = "";
          drawRowWaveforms(track.id);
          drawDockWaveform(selectedTrack());
          if (needsSignal) track.dspAnalyzedAt = Date.now();
        } catch (error) {
          if (isAnalysisAbortError(error, signal)) throw error;
          measurementError = error;
          analysis = preparedAnalysis;
          track.waveformError = error.message || "Не удалось построить локальную волну";
          drawRowWaveforms(track.id);
        } finally {
          track.analysisPerformance.dspMs = Math.round(performance.now() - measurementStarted);
        }
      }
      if (signalTasks.length) {
        if (measurements) {
          for (const task of signalTasks) {
            if (task === "bpm") {
              const tempo = measurements.bpm;
              if (tempo?.bpm) {
                track.bpm = tempo.bpm;
                track.analysisEvidence ??= {};
                track.analysisEvidence.bpm = { value: tempo.bpm, confidence: tempo.confidence };
              }
            } else if (task === "key") {
              const key = measurements.key;
              if (key?.key) {
                track.key = key.key;
                track.camelot = key.camelot;
                track.localKeys = localKeyOptions(key);
                applyLocalKeyForGenre(track);
                track.analysisEvidence ??= {};
                track.analysisEvidence.key = { value: key.camelot || key.key, confidence: key.confidence };
              }
            } else if (task === "energy" && measurements.energy) {
              track.energy = measurements.energy.value;
              track.energyLabel = measurements.energy.label;
            }
            track.analysisTasks[task] = "done";
          }
          const finishedCount = tasks.filter((candidate) => ["done", "error"].includes(track.analysisTasks[candidate])).length;
          updateTrackAnalysisProgress(track, (finishedCount / Math.max(1, tasks.length)) * progressCeiling, "Локальный сигнал · готово", "active", progressCeiling);
          await saveTrack(track);
        } else {
          failed = true;
          for (const task of signalTasks) track.analysisTasks[task] = "error";
          track.analysisError = "Не удалось вычислить локальные аудиопризнаки. " + (measurementError?.message || "Повтори анализ.");
          const finishedCount = tasks.filter((candidate) => ["done", "error"].includes(track.analysisTasks[candidate])).length;
          updateTrackAnalysisProgress(track, (finishedCount / Math.max(1, tasks.length)) * progressCeiling, "Локальный сигнал · ошибка", "error", progressCeiling);
          await saveTrack(track);
          toast(track.analysisError, "error");
        }
      }
      for (const task of audioTasksToRun) {
        if (signalTasks.includes(task)) continue;
        throwIfAnalysisAborted(signal);
        setTask(task);
        try {
          if (task === "cues") throw new Error("Auto Cue работает в программе для Windows: там есть модель сетки ударов.");
          if (task === "genre") {
            if (!analysis) throw measurementError || new Error("Аудиопризнаки недоступны.");
            genreInferenceStarted ??= performance.now();
            const inference = genreInference
              ? await genreInference
              : { result: await analyzeGenreWithMemory(track, analysis, signal) };
            if (inference.error) throw inference.error;
            const result = inference.result;
            track.analysisPerformance.genreMs = Math.round(performance.now() - genreInferenceStarted);
            saveGenreAnalysisEvidence(track, result);
          }
          markTask(task, "done");
        } catch (error) {
          if (isAnalysisAbortError(error, signal)) throw error;
          failed = true;
          markTask(task, "error");
          track.analysisError = task === "genre"
            ? genreModelFailureMessage(error)
            : "Не удалось вычислить " + TASK_LABELS[task] + ".";
          if (task === "genre") {
            setModelStatus("Модель недоступна · звук не отправлен", "error");
            toast(track.analysisError, "error");
          } else toast(track.analysisError + " " + error.message, "error");
        }
      }
      if (!signal?.aborted) setModelStatus("Аудио остаётся на этом устройстве");
    }
  } finally {
    if (context && context.state !== "closed") await context.close().catch(() => {});
    track.analysisPerformance.totalMs = Math.round(performance.now() - trackAnalysisStarted);
    track.currentTask = "";
    delete track.activeTaskIndex;
    delete track.activeTaskCount;
    track.analysisStatus = getTrackAnalysisState({ ...track, analysisStatus: "" });
    updateTrackStatusCell(track);
    if (signal?.aborted) {
      updateTrackAnalysisProgress(track, track.analysisProgress?.value || 0, "Остановлено", "cancelled");
    } else {
      updateTrackAnalysisProgress(track, progressCeiling, failed ? "Проверки завершены с ошибкой" : "Сохраняю результаты",
        failed ? "error" : "active", progressCeiling);
    }
    if (!failed && track.analysisStatus !== "review") track.analysisError = "";
    await saveTrack(track);
    if (!signal?.aborted) {
      updateTrackAnalysisProgress(track, 100, failed ? "Проверки сохранены с ошибкой" : "Результаты сохранены", failed ? "error" : "done");
      await saveTrack(track);
    }
    scheduleRender();
  }
  return !failed;
}

function hybridTasksForTrack(requestedTasks, track = null) {
  return catalogueTasks(requestedTasks, analysisSourcePreferences, canResolveGenreLocally(track));
}

function catalogueIdentity(track) {
  return JSON.stringify([track.fileName, track.artist, track.title, track.sourcePath, track.fileSize, track.lastModified, track.genre,
    track.genreSecondary, track.genreOrigin, track.genreVerified, track.metadataEdited]);
}

const catalogue = createCatalogueQueue({
  lookup: runHybridLookup,
  valid: ({ track, identity }) => tracks.includes(track) && catalogueIdentity(track) === identity && !canResolveGenreLocally(track),
  changed({ track }, state) {
    if (state !== "finished") track.hybridStatus = state;
    else if (["searching", "queued"].includes(track.hybridStatus)) track.hybridStatus = "cancelled";
    if (tracks.includes(track)) updateTrackStatusCell(track);
    scheduleRender();
  },
  failed({ track }, error) {
    track.hybridStatus = "error";
    track.hybridError = error.message;
  },
  async accept({ track }, result) {
    checkSourceErrors(result.source_results);
    track.hybridResult = result;
    track.hybridGenreChecked = true;
    track.hybridError = "";
    track.hybridStatus = "done";
    track.hybridResultAt = Date.now();
    track.analysisTasks ??= {};
    if (result.final_genre) {
      const voters = result.genre_evidence?.pairs?.[0]?.sources || result.sources_used || [];
      if (canApplyOnlineGenre(track, result.genre_confidence, voters.includes("profile"), voters)) {
        const previous = track.genre;
        track.genre = result.final_genre;
        track.genreSecondary = result.final_secondary_genre || (track.genreOrigin !== "archive" && previous && previous !== result.final_genre
          && getGenreFamily(previous) === getGenreFamily(result.final_genre) ? previous : "");
        if (track.genreSecondary === track.genre) track.genreSecondary = "";
        track.genreOrigin = "hybrid";
      }
      track.analysisTasks.genre = "done";
    } else if (track.analysisTasks.genre === "pending") delete track.analysisTasks.genre;
    if (track.analysisStatus !== "analyzing") track.analysisStatus = getTrackAnalysisState({ ...track, analysisStatus: "" });
    await saveTrack(track);
    if (tracks.includes(track) && track.hybridResult === result) await autoSaveConfidentGenreResults([{ track, tasks: ["genre"] }], true);
  }
});

async function runHybridLookup({ track, sources }, signal) {
  const tasks = ["genre"];
  let scannerJobId = "";
  try {
    const evidence = track.analysisEvidence || {};
    const genreEvidence = evidence.genre || {};
    const modelConfidence = { high: 0.72, medium: 0.56, low: 0.4 }[genreEvidence.modelConfidence] || 0.4;
    let acoustid = null;
    if (sources.includes("acoustid") && !sourceKeys.loaded) await refreshSourceSettings(); // the key status is read once, not only when the sources window is opened
    if (sources.includes("acoustid") && sourceKeys.acoustid && sourceKeys.fingerprintTool && tasks.includes("genre")) {
      acoustid = await fingerprintTrack(track, signal).catch(() => null);
      throwIfAnalysisAborted(signal);
    }
    throwIfAnalysisAborted(signal);
    const recognised = acoustid ? await lookupAcoustid(acoustid, signal) : null;
    throwIfAnalysisAborted(signal);
    // The shops (Beatport, Apple Music) are asked first. Only a track they do not carry is searched on the web, in the app's browser
    // window, and its pages go to the engine with a second request: searching every track tripped the search engines' robot checks.
    const searchWeb = window.pywebview?.api?.web_search_pages;
    const canSearchWeb = Boolean(desktopShell && sources.includes("web") && tasks.includes("genre") && typeof searchWeb === "function");
    const runJob = async (webPages) => {
      const response = await fetchLocal("/api/scanner/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          filename: track.fileName,
          metadata: { artist: track.artist, title: track.title },
          tasks,
          sources,
          web_pages: Array.isArray(webPages) ? webPages : [],
          web_deferred: canSearchWeb && !webPages,
          ...(acoustid ? { acoustid: recognised ? { result: recognised, duration: acoustid.duration } : acoustid } : {}),
          ...(Number.isFinite(track.duration) && track.duration > 0 ? { duration: track.duration } : {}),
          local_result: sources.includes("local") ? {
            bpm: evidence.bpm?.value ?? null,
            key: evidence.key?.value ?? null,
            genre: tasks.includes("genre") ? genreEvidence.value : null,
            genre_secondary: tasks.includes("genre") ? genreEvidence.secondaryGenre : "",
            genre_candidates: tasks.includes("genre") ? genreEvidence.candidates : [],
            confidence: tasks.includes("genre") ? modelConfidence : .6,
            metadata: tasks.includes("genre") ? {
              genre_model_confidence: genreEvidence.modelConfidence || "low",
              personal_model: Boolean(genreEvidence.personal),
              genre_agreement: genreEvidence.agreement,
              genre_relative_margin: genreEvidence.relativeMargin
            } : {}
          } : null
        })
      });
      throwIfAnalysisAborted(signal);
      const accepted = await response.json().catch(() => ({}));
      throwIfAnalysisAborted(signal);
      if (!response.ok) throw new Error(accepted.error || "HTTP " + response.status);
      scannerJobId = String(accepted.job_id || "");
      if (!scannerJobId) throw new Error("Scanner Engine не вернул идентификатор задачи.");
      let pollDelay = 100;
      let eventCursor = 0;
      while (true) {
        throwIfAnalysisAborted(signal);
        const statusResponse = await fetchLocal("/api/scanner/jobs/" + encodeURIComponent(scannerJobId) + "?after=" + eventCursor, {
          cache: "no-store",
          signal
        });
        const snapshot = await statusResponse.json().catch(() => ({}));
        throwIfAnalysisAborted(signal);
        if (!statusResponse.ok) throw new Error(snapshot.error || "Scanner Engine вернул HTTP " + statusResponse.status);
        for (const event of snapshot.events || []) {
          eventCursor = Math.max(eventCursor, Number(event.event_id) || 0);
        }
        if (snapshot.status === "completed") return snapshot.result;
        if (snapshot.status === "failed") throw new Error(snapshot.error || "Scanner Engine не смог обработать трек.");
        if (snapshot.status === "cancelled") throw createAnalysisAbortError();
        await waitForAnalysisOrAbort(new Promise((resolve) => window.setTimeout(resolve, pollDelay)), signal);
        pollDelay = Math.min(650, pollDelay * 2);
      }
    };
    let result = await runJob(null);
    if (result?.web_wanted && canSearchWeb) {
      const names = searchNamesFor(track, recognised);
      const pages = await Promise.resolve(searchWeb.call(window.pywebview.api, names.fileName, names.artist, names.title)).catch(() => []);
      throwIfAnalysisAborted(signal);
      if (Array.isArray(pages) && pages.length) result = await runJob(pages);
    }
    if (!result || typeof result !== "object") throw new Error("Scanner Engine не вернул результат сверки.");
    return result;
  } catch (error) {
    if (scannerJobId && signal.aborted) {
      void fetch("/api/scanner/jobs/" + encodeURIComponent(scannerJobId), { method: "DELETE", cache: "no-store" }).catch(() => {});
    }
    throw error;
  }
}

function stopCurrentAnalysis() {
  if (!analysisInProgress || activeAnalysisController?.signal.aborted) return;
  activeAnalysisController?.abort(createAnalysisAbortError());
  catalogue.stop();
  queueProgress.cancelled = true;
  setModelStatus("Останавливаю анализ…", "loading");
  renderWorkflow();
}

async function runLocalQueue(queue, concurrency, signal) {
  if (!queue.length) return;
  queueProgress.phase = "local";
  queueProgress.completed = analysisSession.completedTrackIds.size;
  queueProgress.total = analysisSession.total || queue.length;
  queueProgress.activeTrackIds = [];
  queueProgress.currentTrackId = null;
  queueProgress.currentLabel = "";
  renderWorkflow();
  await runConcurrentQueue(queue, concurrency, async (entry, index) => {
    const { track, tasks, hybridTasks } = entry;
    queueProgress.activeTrackIds.push(track.id);
    queueProgress.currentTrackId ||= track.id;
    queueProgress.currentLabel = tasks.map((task) => TASK_LABELS[task]).join(" · ");
    setModelStatus("Локальный анализ · трек " + (index + 1) + " из " + queue.length, "loading");
    renderWorkflow();
    try {
      await processAnalysisEntry(entry,
        (item, selected) => waitForAnalysisOrAbort(processSelectedTasks(item, selected, signal), signal),
        () => {
          if (networkStopped.has(signal) || !hybridTasksForTrack(hybridTasks, track).length) return false;
          return catalogue.has(track.id) || catalogue.enqueue(track.id, {
            track, identity: catalogueIdentity(track), sources: selectedAnalysisSources(analysisSourcePreferences)
          });
        }, signal);
      throwIfAnalysisAborted(signal);
      if (!tasks.length) updateTrackAnalysisProgress(track, 100, "Локальный анализ", "done");
    } catch (error) {
      if (!isAnalysisAbortError(error, signal)) {
        track.analysisStatus = "error";
        track.analysisError = "Не удалось завершить анализ: " + error.message;
        updateTrackAnalysisProgress(track, 99, "Сохраняю ошибку обработки", "error");
        const persisted = await saveTrack(track).then(() => true, () => false);
        if (persisted) {
          updateTrackAnalysisProgress(track, 100, "Ошибка обработки сохранена", "error");
          await saveTrack(track).catch(() => {});
        }
        scheduleRender();
        toast(track.analysisError, "error");
      }
    } finally {
      if (!signal?.aborted) {
        completeAnalysisSessionTrack(track.id);
      }
      queueProgress.completed = analysisSession.completedTrackIds.size;
      queueProgress.activeTrackIds = queueProgress.activeTrackIds.filter((id) => id !== track.id);
      queueProgress.currentTrackId = queueProgress.activeTrackIds[0] || null;
      queueProgress.currentLabel = queueProgress.currentTrackId
        ? tracks.find((item) => item.id === queueProgress.currentTrackId)?.currentTask || ""
        : "";
      renderWorkflow();
    }
  }, signal);
}

async function autoSaveConfidentGenreResults(queue, quiet = false) {
  if (!autoSaveGenreMemory) return;
  const genreTracks = queue.filter(({ tasks, hybridTasks }) => (
    [...(tasks ?? []), ...(hybridTasks ?? [])].includes("genre")
  )).map(({ track }) => track);
  const result = autoConfirmGenreTracks(genreTracks);
  if (!result.acceptedCount) return;
  await Promise.all(result.updatedTracks.map(saveTrack));
  let savedCount = 0;
  if (result.examples.length) {
    try {
      await storeGenreLearningExamples(result.examples);
      savedCount = result.examples.length;
    } catch (error) {
      toast("Уверенные жанры подтверждены, но память не обновлена: " + error.message, "warning");
    }
  }
  render();
  if (quiet) return;
  const savedNote = savedCount ? " В жанровую память добавлено: " + savedCount + "." : "";
  const pendingNote = result.pendingCount ? " Для " + result.pendingCount + " жанров аудиопрофиль пока не готов." : "";
  toast("Автоматически подтверждено уверенных жанров: " + result.acceptedCount + "." + savedNote + pendingNote);
}

async function runAnalysisPhases(queue, concurrency, signal) {
  const release = queue.some(entry => entry.tasks.length) ? catalogue.hold() : null;
  try {
    if (queue.some(entry => entry.tasks.includes("genre"))) await refreshGenreMemory();
    throwIfAnalysisAborted(signal);
    await runLocalQueue(queue, concurrency, signal);
    if (!signal.aborted) await autoSaveConfidentGenreResults(queue.filter(entry => !entry.external));
    return !signal.aborted;
  } finally {
    release?.();
    const stuck = queue.map(({ track }) => track).filter((track) => track.analysisStatus === "analyzing");
    for (const track of stuck) Object.assign(track, recoverInterruptedAnalysis(track));
    await Promise.all(stuck.map((track) => saveTrack(track).catch(() => {})));
    if (stuck.length) scheduleRender();
  }
}

// Checked tracks are analysed on their own; with no checkmarks the whole list is analysed.
function analysisScopeTracks() {
  const listed = visibleTracks().filter(listedInView);
  const checked = listed.filter((track) => selectedForSet.has(track.id));
  return checked.length ? checked : listed;
}

async function runSelectiveAnalysis(explicitTracks = null) {
  const givenTracks = Array.isArray(explicitTracks) ? explicitTracks : null; // tracks chosen elsewhere (the genre folder window) are scanned on their own
  if (analysisInProgress) {
    stopCurrentAnalysis();
    return;
  }
  if (trackImportInProgress) {
    toast("Дождись завершения импорта перед запуском анализа.", "warning");
    return;
  }
  const requestedTasks = selectedAnalysisTasks();
  if (!requestedTasks.length) {
    toast("Выбери хотя бы одну проверку.", "warning");
    return;
  }
  const selectedSources = selectedAnalysisSources(analysisSourcePreferences);
  const localTasks = analysisSourcePreferences.local ? requestedTasks : requestedTasks.filter((task) => task !== "genre");
  if (requestedTasks.includes("genre") && !selectedSources.length) {
    toast("Для анализа жанра включи хотя бы один источник: Local, Beatport, Spotify или Open Web.", "warning");
    return;
  }
  const queue = (givenTracks ?? analysisScopeTracks()).map((track) => {
    const pending = pendingAnalysisTasks(track, localTasks);
    if (pending.includes("genre")) catalogue.cancel(track.id);
    return { track, tasks: pending, hybridTasks: hybridTasksForTrack(requestedTasks, track) };
  }).filter((entry) => entry.tasks.length || entry.hybridTasks.length);
  if (!queue.length) {
    toast("Выбранные проверки уже выполнены. Для повторного анализа выбери трек и нажми кнопку повтора.");
    return;
  }
  const beatGrid = queue.some(entry => entry.tasks.includes("bpm") || entry.tasks.includes("cues"));
  const concurrency = selectedTrackConcurrency(queue.length, beatGrid);
  configureScanWorkerBudget(analysisSourcePreferences.local && requestedTasks.includes("genre"), concurrency);
  analysisInProgress = true;
  const controller = new AbortController();
  activeAnalysisController = controller;
  const { signal } = controller;
  beginAnalysisSession(queue);
  renderWorkflow();
  try {
    // Stop answers at once: the run does not wait for work that is already in flight (it winds down by itself and its results are ignored)
    await waitForAnalysisOrAbort(runAnalysisPhases(queue, concurrency, signal), signal);
  } catch (error) {
    if (!isAnalysisAbortError(error, signal)) throw error;
  } finally {
    analysisInProgress = false;
    clearInterval(elapsedTimer);
    byId("queue-elapsed").hidden = true;
    restoreScanWorkerBudget();
    queueProgress.cancelled = signal.aborted;
    queueProgress.currentTrackId = null;
    queueProgress.currentLabel = "";
    queueProgress.activeTrackIds = [];
    if (activeAnalysisController === controller) activeAnalysisController = null;
    if (signal.aborted) {
      setModelStatus("Анализ остановлен");
      toast("Анализ остановлен. Завершённые результаты сохранены.", "warning");
    }
    else if (!elements.modelStatus.classList.contains("is-error")) setModelStatus("Аудио остаётся на этом устройстве");
    render();
  }
}

async function repeatSelectedTasks() {
  if (trackImportInProgress) {
    toast("Дождись завершения импорта перед повторной проверкой.", "warning");
    return;
  }
  const track = selectedTrack();
  const requestedTasks = selectedAnalysisTasks();
  if (!track || !requestedTasks.length || analysisInProgress) return;
  const selectedSources = selectedAnalysisSources(analysisSourcePreferences);
  if (requestedTasks.includes("genre") && !selectedSources.length) {
    toast("Для анализа жанра включи хотя бы один источник: Local, Beatport, Spotify или Open Web.", "warning");
    return;
  }
  const localTasks = analysisSourcePreferences.local ? requestedTasks : requestedTasks.filter((task) => task !== "genre");
  if (requestedTasks.includes("genre")) catalogue.cancel(track.id);
  const hybridTasks = hybridTasksForTrack(requestedTasks, track);
  const runTasks = [...new Set([...localTasks, ...hybridTasks])];
  if (!runTasks.length) return;
  configureScanWorkerBudget(analysisSourcePreferences.local && requestedTasks.includes("genre"), 1);
  track.analysisTasks ??= {};
  for (const task of runTasks) track.analysisTasks[task] = "pending";
  analysisInProgress = true;
  const controller = new AbortController();
  activeAnalysisController = controller;
  const runQueue = [{
    track,
    tasks: localTasks,
    hybridTasks
  }];
  beginAnalysisSession(runQueue);
  queueProgress.currentTrackId = track.id;
  queueProgress.currentLabel = runTasks.map((task) => TASK_LABELS[task]).join(" · ");
  renderWorkflow();
  try {
    await waitForAnalysisOrAbort(runAnalysisPhases(runQueue, 1, controller.signal), controller.signal);
  } catch (error) {
    if (!isAnalysisAbortError(error, controller.signal)) throw error;
  } finally {
    analysisInProgress = false;
    clearInterval(elapsedTimer);
    byId("queue-elapsed").hidden = true;
    restoreScanWorkerBudget();
    queueProgress.cancelled = controller.signal.aborted;
    queueProgress.currentTrackId = null;
    queueProgress.currentLabel = "";
    if (activeAnalysisController === controller) activeAnalysisController = null;
    if (controller.signal.aborted) setModelStatus("Анализ остановлен");
    render();
  }
}

async function fileExists(directory, name) {
  try {
    await directory.getFileHandle(name);
    return true;
  } catch (error) {
    if (error.name === "NotFoundError") return false;
    if (error.name === "TypeMismatchError") return true;
    throw error;
  }
}

async function findExistingExportDirectory(relativeDirectory) {
  let directory = exportDirectory();
  for (const segment of String(relativeDirectory ?? "").split("/").filter(Boolean)) {
    try {
      directory = await directory.getDirectoryHandle(segment);
    } catch (error) {
      if (error.name === "NotFoundError") return null;
      throw error;
    }
  }
  return directory;
}

async function listExistingExportNames(relativeDirectory, cache) {
  const cacheKey = String(relativeDirectory ?? "").toLocaleLowerCase();
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const directory = await findExistingExportDirectory(relativeDirectory);
  if (!directory) {
    cache.set(cacheKey, new Set());
    return cache.get(cacheKey);
  }
  if (typeof directory.values !== "function") {
    cache.set(cacheKey, null);
    return null;
  }
  const names = new Set();
  for await (const entry of directory.values()) {
    if (entry.kind === "file") names.add(entry.name.toLocaleLowerCase());
  }
  cache.set(cacheKey, names);
  return names;
}

async function buildExportTrackPlan(candidates) {
  const reservedNames = new Set();
  const libraryIndex = await indexLibraryAudio(exportDirectory());
  // The DJ base lists its files with their sizes: a file of the same size and extension is the same track under another name.
  const bySize = new Map();
  for (const matches of libraryIndex.values()) {
    for (const match of matches) {
      const size = Number(match.handle?.size);
      if (!Number.isFinite(size) || size <= 0) continue;
      const key = size + "|" + (match.name.match(/\.[a-z0-9]{2,5}$/i)?.[0] || "").toLowerCase();
      if (!bySize.has(key)) bySize.set(key, []);
      bySize.get(key).push(match);
    }
  }
  const inThisExport = new Map();  // size|extension -> the path the first copy of that file gets in this export
  const plan = [];
  for (const { track, source } of candidates) {
    const relativeDirectory = exportFolderForTrack(track, libraryFolders);
    const cleaned = track.analysisTasks?.name === "done";
    const originalStem = source.name.replace(/\.[a-z0-9]{2,5}$/i, "");
    const stem = cleaned ? track.cleanedName || cleanTrackName(track) : originalStem;
    const safeStem = makeCleanFolderName(stem || originalStem);
    const extension = source.name.match(/\.[a-z0-9]{2,5}$/i)?.[0]?.toLowerCase() || "";
    let outputName = safeStem + extension;
    let collision = 2;
    let hadCollision = false;
    const relativeBase = relativeDirectory + "/";
    // Two tracks of this very export with one name still get a suffix; files already in the library are duplicates, not collisions.
    while (reservedNames.has((relativeBase + outputName).toLocaleLowerCase())) {
      hadCollision = true;
      outputName = safeStem + " (" + collision + ")" + extension;
      collision += 1;
    }
    reservedNames.add((relativeBase + outputName).toLocaleLowerCase());
    const duplicates = [];
    const seen = new Set();
    for (const match of libraryIndex.get(outputName.toLocaleLowerCase()) ?? []) {
      const size = match.handle.size ?? (await match.handle.getFile().catch(() => null))?.size;
      const path = (match.folder ? match.folder + "/" : "") + match.name;
      seen.add(path.toLocaleLowerCase());
      duplicates.push({ path, sameFolder: match.folder.toLocaleLowerCase() === relativeDirectory.toLocaleLowerCase(), identical: size === source.size });
    }
    const sizeKey = source.size + "|" + extension;
    for (const match of bySize.get(sizeKey) ?? []) {
      const path = (match.folder ? match.folder + "/" : "") + match.name;
      if (seen.has(path.toLocaleLowerCase())) continue;
      seen.add(path.toLocaleLowerCase());
      duplicates.push({ path, sameFolder: match.folder.toLocaleLowerCase() === relativeDirectory.toLocaleLowerCase(), identical: true, otherName: true });
    }
    // the same file twice in one export (a duplicate inside the library): the second one is a duplicate of the first
    if (inThisExport.has(sizeKey)) duplicates.push({ path: inThisExport.get(sizeKey), sameFolder: true, identical: true, inExport: true });
    else inThisExport.set(sizeKey, relativeBase + outputName);
    plan.push({ track, source, relativeDirectory, outputName, requiresReview: requiresGenreReview(track), hadCollision, duplicates });
  }
  return plan;
}

async function buildExportPlaylistPlan() {
  const reservedNames = new Set();
  const existingNames = playlists.length ? await listExistingExportNames("Playlists", new Map()) : new Set();
  const plan = [];
  for (const playlist of playlists) {
    const stem = makeCleanFolderName(playlist.name);
    let outputName = stem + ".m3u8";
    let collision = 2;
    let hadCollision = false;
    while (reservedNames.has(outputName.toLocaleLowerCase())
      || (existingNames ? existingNames.has(outputName.toLocaleLowerCase()) : false)
      || (existingNames === null && await fileExists(await findExistingExportDirectory("Playlists"), outputName))) {
      hadCollision = true;
      outputName = stem + " (" + collision + ").m3u8";
      collision += 1;
    }
    reservedNames.add(outputName.toLocaleLowerCase());
    plan.push({ playlist, outputName, hadCollision });
  }
  return plan;
}

// Session log of exports: what was written, what was a duplicate and what was done with it.
const exportLog = { runs: [] };

function describeExportItem(item) {
  return { path: item.relativeDirectory + "/" + item.outputName, existing: item.duplicates[0]?.path || "" };
}

function recordExport(run) {
  const entry = { at: new Date(), kind: "export", ...run };
  exportLog.runs.unshift(entry);
  renderExportStats();
  return entry;
}

// Things done outside an export that belong in the same journal: duplicates removed from the library, extra copies moved away.
function recordLogEvent(kind, fields) {
  exportLog.runs.unshift({ at: new Date(), kind, ...fields });
  renderExportStats();
}

function exportTotals() {
  let exported = 0;
  let duplicates = 0;
  let removed = 0;
  for (const run of exportLog.runs) {
    exported += (run.added?.length ?? 0) + (run.overwritten?.length ?? 0);
    duplicates += (run.overwritten?.length ?? 0) + (run.skipped?.length ?? 0);
    removed += (run.removedDuplicates?.length ?? 0) + (run.movedDuplicates?.length ?? 0);
  }
  return { exported, duplicates, removed };
}

function renderExportStats() {
  const { exported, duplicates } = exportTotals();
  elements.telemetryExported.textContent = String(exported);
  elements.telemetryDuplicates.textContent = String(duplicates);
}

function openExportLog() {
  const { exported, duplicates } = exportTotals();
  const exportRuns = exportLog.runs.filter((run) => run.kind === "export").length;
  elements.exportLogSummary.textContent = exportLog.runs.length
    ? "Экспортов за сессию: " + exportRuns + " · записано треков: " + exported + " · дубликатов: " + duplicates
    : "В этой сессии экспорта ещё не было.";
  const list = (title, rows = [], render) => rows.length
    ? '<details' + '><summary>' + title + " · " + rows.length + '</summary><ul class="export-preview-files">'
      + rows.slice(0, 400).map(render).join("") + (rows.length > 400 ? '<li class="export-preview-more">Показаны первые 400 из ' + rows.length + '.</li>' : "") + "</ul></details>"
    : "";
  elements.exportLogBody.innerHTML = exportLog.runs.map((run, index) => (
    '<section class="export-log-run"' + (index === 0 ? ' data-latest="true"' : "") + '><h3>' + escapeHtml(run.at.toLocaleString()) + (run.kind === "duplicates-removed" ? ' <small>Дубликаты в библиотеке</small>' : run.kind === "duplicates-moved" ? ' <small>Дубликаты в папке</small>' : "") + '</h3>'
    + list("Экспортировано", run.added, (path) => '<li><code>' + escapeHtml(path) + '</code></li>')
    + list("Перезаписано (были дубликатами)", run.overwritten, (item) => '<li><span>' + escapeHtml(item.path) + '</span><code>' + escapeHtml(item.existing) + '</code></li>')
    + list("Пропущено (дубликаты)", run.skipped, (item) => '<li><span>' + escapeHtml(item.path) + '</span><code>уже есть: ' + escapeHtml(item.existing) + '</code></li>')
    + list("Удалены исходные файлы", run.deletedOriginals, (name) => '<li><code>' + escapeHtml(name) + '</code></li>')
    + list("Исходные файлы оставлены", run.keptOriginals, (name) => '<li><code>' + escapeHtml(name) + '</code></li>')
    + list("Убраны дубликаты из библиотеки", run.removedDuplicates, (item) => '<li><span>' + escapeHtml(item.name) + '</span><code>' + escapeHtml(item.file) + (item.size ? " · " + escapeHtml(item.size) : "") + '</code></li>')
    + (run.removedDuplicates?.length ? '<p class="export-log-note">Исходные файлы на диске не затронуты.</p>' : "")
    + list("Перенесены в _Duplicates", run.movedDuplicates, (item) => '<li><span>' + escapeHtml(item.name) + '</span><code>' + escapeHtml(item.folder) + '</code></li>')
    + "</section>"
  )).join("");
  elements.exportLogBody.querySelectorAll('[data-latest="true"] details').forEach((details) => { details.open = true; });
  elements.exportLogDialog.showModal();
}

function askDuplicateDecision(items) {
  const dialog = elements.exportDuplicatesDialog;
  const identical = items.filter((item) => item.duplicates.some((duplicate) => duplicate.identical)).length;
  elements.exportDuplicatesSummary.textContent = items.length + " из выбранных треков уже есть в библиотеке"
    + (identical ? " (идентичных по размеру: " + identical + ")" : "") + ".";
  elements.exportDuplicatesList.innerHTML = items.slice(0, 250).map((item) => (
    '<li><span>' + escapeHtml([item.track.artist, item.track.title || item.track.fileName].filter(Boolean).join(" — ") || item.source.name)
    + (item.duplicates[0].identical ? "" : ' <em class="export-duplicate">другой размер</em>')
    + '</span><code>' + escapeHtml(item.duplicates[0].path) + '</code></li>'
  )).join("") + (items.length > 250 ? '<li class="export-preview-more">Показаны первые 250 из ' + items.length + '.</li>' : "");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(["skip", "overwrite"].includes(dialog.returnValue) ? dialog.returnValue : null), { once: true });
  });
}

function openExportPreview(plan, removeOriginals, removableCount, retainedCount) {
  const dialog = elements.exportPreviewDialog;
  if (typeof dialog.showModal !== "function") {
    toast("Этот браузер не поддерживает безопасный предпросмотр экспорта.", "warning");
    return Promise.resolve(false);
  }
  const summary = summarizeExportPlan(plan.tracks);
  const duplicateCount = plan.tracks.filter((item) => item.duplicates.length).length;
  elements.exportPreviewSummary.textContent = summary.trackCount + " копий · " + summary.folders.length + " папок · "
    + duplicateCount + " уже есть в библиотеке · " + summary.reviewCount + " на ручную проверку";
  elements.exportPreviewFolders.innerHTML = summary.folders.map((folder) => (
    '<li><span>' + escapeHtml(folder.name) + '</span><strong>' + folder.count + '</strong></li>'
  )).join("");
  const files = plan.tracks.map((item) => ({
    title: [item.track.artist, item.track.title || item.track.fileName].filter(Boolean).join(" — ") || item.source.name,
    path: item.relativeDirectory + "/" + item.outputName,
    review: item.requiresReview,
    duplicate: item.duplicates[0] ? (item.duplicates[0].identical ? "уже есть: " : "есть файл с таким именем, другой размер: ") + item.duplicates[0].path : ""
  }));
  for (const item of plan.playlists) files.push({
    title: "Сет · " + item.playlist.name,
    path: "Playlists/" + item.outputName,
    review: false
  });
  const previewLimit = 250;
  elements.exportPreviewFiles.innerHTML = files.slice(0, previewLimit).map((item) => (
    '<li><span>' + escapeHtml(item.title) + (item.review ? ' <em>проверить жанр</em>' : '')
    + (item.duplicate ? ' <em class="export-duplicate">' + escapeHtml(item.duplicate) + '</em>' : '')
    + '</span><code>' + escapeHtml(item.path) + '</code></li>'
  )).join("") + (files.length > previewLimit
    ? '<li class="export-preview-more">Показаны первые ' + previewLimit + ' путей из ' + files.length + '; сводка папок учитывает весь экспорт.</li>'
    : "");
  const notes = [];
  if (summary.reviewCount) notes.push(summary.reviewCount + " трек(ов) без надёжной метки или с расхождением пойдут в Needs review.");
  if (duplicateCount) notes.push("Перезапись: " + duplicateCount + " файл(ов) с тем же именем в папках жанров будут заменены.");
  if (summary.collisionCount || plan.playlists.some((item) => item.hadCollision)) notes.push("Одинаковые имена внутри этого экспорта получат суффикс.");
  if (removeOriginals) notes.push("Оригиналы пока не удаляются: после записи копий появится отдельное подтверждение удаления.");
  if (retainedCount) notes.push(retainedCount + " исходник(ов) не связаны с выбранной исходной папкой и останутся на месте.");
  elements.exportPreviewNote.textContent = notes.join(" ") || "Оригиналы останутся нетронутыми. Ни одна папка не создаётся до подтверждения.";
  elements.exportPreviewAccept.textContent = removeOriginals ? "Продолжить экспорт" : "Экспортировать копии";
  elements.exportPreviewAccept.classList.add("button-tape");
  elements.exportPreviewAccept.classList.remove("button-danger");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
  });
}

// ---- Rekordbox: one XML with what Rekordbox reads (as Mixed In Key writes it): BPM, key, genre, energy, grid and Auto Cue points ----
const REKORDBOX_XML_STORAGE = "oa-engine.rekordbox-xml";
const trackFileRef = (track) => (track.djBasePath && djBase.path ? { relative: track.djBasePath } : track.sourcePath ? { path: track.sourcePath } : null);
const isRekordboxReady = (track) => Boolean(trackFileRef(track)) && Boolean(track.autoCues?.cues?.length || Number.isFinite(track.bpm) || track.camelot || track.key || track.genre);

function rekordboxXmlPath() {
  try {
    return localStorage.getItem(REKORDBOX_XML_STORAGE) || "";
  } catch {
    return "";
  }
}

function setRekordboxXmlPath(path) {
  try {
    if (path) localStorage.setItem(REKORDBOX_XML_STORAGE, path);
    else localStorage.removeItem(REKORDBOX_XML_STORAGE);
  } catch {
    // storage blocked: the choice lasts until the window closes
  }
  renderRekordboxTarget();
}

function renderRekordboxTarget() {
  const path = rekordboxXmlPath();
  byId("rekordbox-xml-state").textContent = path ? "Файл Rekordbox: " + path : "Свой файл программы: O.A. Engine - Rekordbox.xml";
  byId("clear-rekordbox-xml").hidden = !path;
}

function rekordboxItems() {
  return tracks.filter(isRekordboxReady).map((track) => {
    const cues = track.autoCues?.cues?.length ? track.autoCues : null;
    return {
      ...trackFileRef(track),
      title: track.title || track.cleanedName || track.fileName, artist: track.artist || "", key: track.camelot || track.key || "",
      genre: track.genre && track.genreOrigin !== "pending" ? track.genre : "", duration: track.duration || 0,
      // the app measures energy 0-100; Rekordbox users know Mixed In Key's 1-10
      energy: Number.isFinite(track.energy) ? Math.min(10, Math.max(1, Math.round(track.energy / 10))) : null,
      bpm: cues?.bpm || (Number.isFinite(track.bpm) ? track.bpm : null),
      ...(cues ? { firstBeat: cues.firstBeat, beatsPerBar: cues.beatsPerBar || 4, cues: cues.cues } : {})
    };
  });
}

async function chooseRekordboxXml() {
  if (typeof window.pywebview?.api?.choose_rekordbox_xml !== "function") {
    toast("Выбор файла работает в программе для Windows. Без него данные пишутся в свой XML программы.", "warning");
    return;
  }
  try {
    const path = await window.pywebview.api.choose_rekordbox_xml();
    if (path) setRekordboxXmlPath(path);
  } catch (error) {
    toast("Не удалось открыть выбор файла: " + error.message, "error");
  }
}

async function exportAutoCues() {
  const items = rekordboxItems();
  if (!items.length) {
    toast("Нет треков с файлом на диске и данными для Rekordbox. Сначала проанализируй треки.", "warning");
    return;
  }
  elements.exportRekordbox.disabled = true;
  try {
    const saved = await exportRekordboxXml(items, rekordboxXmlPath());
    toast("Rekordbox XML: обновлено " + saved.updated + ", добавлено " + saved.added + (saved.skipped ? ", файлов не найдено: " + saved.skipped : "")
      + ". В Rekordbox: Настройки → Дополнительно → База данных → rekordbox xml, укажи этот файл, затем выдели треки и «Импорт в коллекцию».");
  } catch (error) {
    toast("Не удалось записать Rekordbox XML: " + error.message, "error");
  } finally {
    renderWorkflow();
  }
}

// The export's own progress under its button: a bar with "N of M" and the file being written, then what was written where.
// It stays after the export (the status line and the toast vanish), so it is always clear whether the copies reached the folder.
function showExportProgress({ state, done = 0, total = 0, title, detail = "" }) {
  const box = byId("export-progress");
  box.hidden = false;
  box.dataset.state = state;
  byId("export-progress-title").textContent = title;
  byId("export-progress-count").textContent = total ? done + " / " + total : "";
  byId("export-progress-bar").value = total ? done / total : state === "busy" ? 0 : 1;
  if (state === "busy" && !total) byId("export-progress-bar").removeAttribute("value"); // preparing: a moving bar, no count yet
  byId("export-progress-detail").textContent = detail;
  // the export buttons (in the window and "Export" in the header) show the same share: blue filling with green while busy,
  // plain green again when done
  for (const button of [elements.exportLibrary, byId("open-settings")]) {
    button.dataset.state = state === "busy" ? "busy" : "";
    button.style.setProperty("--export-share", (total ? Math.round(done / total * 100) : 0) + "%");
  }
  byId("export-progress-close").hidden = state === "busy";
  // "Open folder" needs the folder's full path: the desktop app knows it when the export folder is the DJ base set in the settings
  const destination = exportDirectory();
  const folder = djBase.path && destination?.name && djBase.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() === destination.name ? djBase.path : "";
  byId("export-progress-open").hidden = state === "busy" || !folder || typeof window.pywebview?.api?.open_folder !== "function";
  byId("export-progress-open").dataset.folder = folder;
}

async function exportPreparedLibrary() {
  if (!tracks.length) {
    toast("Сначала добавь треки в библиотеку.", "warning");
    return;
  }
  const destination = exportDirectory();
  if (!destination) {
    toast("Сначала выбери папку DJ-библиотеки.", "warning");
    return;
  }
  // the DJ database folder is written by the local server: no browser permission to ask for
  if (!destination.viaServer) try {
    if (typeof libraryDirectory.requestPermission === "function") {
      libraryDirectoryAccess = await libraryDirectory.requestPermission({ mode: "readwrite" });
    } else {
      libraryDirectoryAccess = await libraryDirectory.queryPermission?.({ mode: "readwrite" }) ?? "granted";
    }
  } catch (error) {
    libraryDirectoryAccess = "denied";
    toast("Не удалось получить доступ к папке: " + error.message, "error");
    renderWorkflow();
    return;
  }
  if (!destination.viaServer && libraryDirectoryAccess !== "granted") {
    toast("Нет доступа к этой папке. Нажми «Обновить жанровые папки» и разреши доступ.", "warning");
    renderWorkflow();
    return;
  }
  showExportProgress({ state: "busy", title: "Подготовка экспорта…" });
  const candidates = [];
  for (const track of tracks.filter((item) => !item.hiddenInList)) {
    const source = await loadTrackMedia(track.id);
    if (source) candidates.push({ track, source });
  }
  byId("export-progress").hidden = true; // shown again once the copies are really being written (after the preview is confirmed)
  elements.exportLibrary.dataset.state = "";
  byId("open-settings").dataset.state = "";
  if (!candidates.length) {
    toast("Не осталось доступных локальных файлов для экспорта.", "warning");
    return;
  }
  const removeOriginals = elements.deleteOriginals.checked;
  const removableCount = candidates.filter(({ track }) => canRemoveOriginal(track)).length;
  const retainedCount = candidates.length - removableCount;
  if (removeOriginals && !removableCount) {
    elements.deleteOriginals.checked = false;
    toast("Для этих файлов нет доступа на удаление. Исходники останутся на месте.", "warning");
    renderWorkflow();
    return;
  }
  let exportPlan;
  try {
    exportPlan = {
      tracks: await buildExportTrackPlan(candidates),
      playlists: await buildExportPlaylistPlan()
    };
  } catch (error) {
    toast("Не удалось подготовить предпросмотр: " + error.message, "error");
    return;
  }
  // The library folder has just been scanned: if some tracks are already in it, ask before anything is written.
  const duplicateItems = exportPlan.tracks.filter((item) => item.duplicates.length);
  let duplicateMode = "none";
  if (duplicateItems.length) {
    duplicateMode = await askDuplicateDecision(duplicateItems);
    if (!duplicateMode) return;
    if (duplicateMode === "skip") exportPlan.tracks = exportPlan.tracks.filter((item) => !item.duplicates.length);
    // overwriting never writes one file twice, and a copy under another name is not overwritten by a new name: those are left out too
    if (duplicateMode === "overwrite") exportPlan.tracks = exportPlan.tracks.filter((item) => !item.duplicates.some((duplicate) => duplicate.inExport || duplicate.otherName));
    if (!exportPlan.tracks.length && !exportPlan.playlists.length) {
      recordExport({ added: [], overwritten: [], skipped: duplicateItems.map(describeExportItem) });
      toast("Все эти треки уже есть в библиотеке (" + duplicateItems.length + "), ничего не записано.", "warning");
      return;
    }
  }
  if (!await openExportPreview(exportPlan, removeOriginals, removableCount, retainedCount)) return;
  const exported = [];
  let tagged = 0;
  try {
    for (let index = 0; index < exportPlan.tracks.length; index += 1) {
      const item = exportPlan.tracks[index];
      const { track, source, relativeDirectory, outputName } = item;
      setModelStatus("Экспорт " + (index + 1) + " из " + exportPlan.tracks.length, "loading");
      showExportProgress({ state: "busy", done: index, total: exportPlan.tracks.length, title: "Экспорт копий", detail: relativeDirectory + "/" + outputName });
      const genreDirectory = await ensureDirectoryAtPath(destination, relativeDirectory);
      const basePath = relativeDirectory + "/";
      let output = source;
      if (/\.mp3$/i.test(source.name)) {
        const result = await writeMp3Tags(source, {
          title: track.title, artist: track.artist, genre: genreDisplayName(track),
          bpm: Number.isFinite(track.bpm) ? Math.round(track.bpm) : null,
          key: track.camelot || track.key
        });
        if (result.updated) tagged += 1;
        output = result.file;
      }
      await writeFile(genreDirectory, outputName, output, removeOriginals);
      track.cleanFileName = basePath + outputName;
      exported.push({ track, source });
    }
    if (exportPlan.playlists.length) {
      const setDirectory = await destination.getDirectoryHandle("Playlists", { create: true });
      for (const { playlist, outputName } of exportPlan.playlists) {
        const members = playlist.trackIds.map((id) => tracks.find((track) => track.id === id)).filter(Boolean);
        await writeFile(setDirectory, outputName,
          new Blob([buildM3u8(members, (track) => track.cleanFileName || track.fileName)], { type: "audio/x-mpegurl;charset=utf-8" }));
      }
    }
    for (const { track } of exported) {
      await saveTrack(track);
    }
    const exportRun = recordExport({
      deletedOriginals: [],
      keptOriginals: [],
      added: exportPlan.tracks.filter((item) => !item.duplicates.length).map((item) => item.relativeDirectory + "/" + item.outputName),
      overwritten: duplicateMode === "overwrite" ? duplicateItems.map(describeExportItem) : [],
      skipped: duplicateMode === "skip" ? duplicateItems.map(describeExportItem) : []
    });
    let removedOriginals = 0;
    let keptOriginals = 0;
    let cleanupWarnings = 0;
    let deleteApproved = false;
    const removableExports = exported.filter(({ track }) => canRemoveOriginal(track));
    if (removeOriginals && removableExports.length) {
      deleteApproved = await confirmAction(
        "Подготовленные копии записаны и проверены. Удалить " + removableExports.length
          + " исходных файлов из выбранных папок? Файлы, которые изменились после импорта, приложение оставит.",
        "Удалить исходники",
        { destructive: true, title: "Подтверди удаление исходников" }
      );
    }
    if (deleteApproved) {
      for (const { track } of exported) {
        if (!canRemoveOriginal(track)) {
          keptOriginals += 1;
          exportRun.keptOriginals.push(track.fileName);
          continue;
        }
        try {
          await removeVerifiedOriginal(track);
          removedOriginals += 1;
          exportRun.deletedOriginals.push(track.fileName);
          const cleanupErrors = await detachDeletedOriginal(track);
          if (cleanupErrors.length) cleanupWarnings += 1;
        } catch (error) {
          track.sourceDeleteError = error.message;
          await saveTrack(track).catch(() => {});
          keptOriginals += 1;
          exportRun.keptOriginals.push(track.fileName + " (" + error.message + ")");
        }
      }
    } else if (removeOriginals) {
      keptOriginals = removableExports.length;
    }
    elements.deleteOriginals.checked = false;
    if (destination.viaServer) await loadDjBase(); // the base's index picks up the new copies and genre folders
    else {
      libraryFolders = await discoverGenreFolders(libraryDirectory);
      libraryDirectoryAccess = "granted";
    }
    render();
    setModelStatus("Аудио остаётся на этом устройстве");
    const removalSummary = deleteApproved
      ? "; исходников удалено: " + removedOriginals + (keptOriginals ? ", оставлено: " + keptOriginals : "")
      : removeOriginals ? "; удаление отменено, оригиналы оставлены"
      : "; оригиналы оставлены";
    const cleanupSummary = cleanupWarnings ? "; для " + cleanupWarnings + " трек(ов) не удалось полностью очистить данные браузера" : "";
    const duplicateSummary = !duplicateItems.length ? ""
      : duplicateMode === "skip" ? "; дубликатов пропущено: " + duplicateItems.length : "; дубликатов перезаписано: " + duplicateItems.length;
    toast("Экспортировано копий: " + exported.length + duplicateSummary + "; MP3-теги обновлены: " + tagged + removalSummary + cleanupSummary + ".");
    showExportProgress({
      state: "done", done: exported.length, total: exportPlan.tracks.length, title: "Готово",
      detail: "Записано треков: " + exported.length + " · папок жанров: " + new Set(exportPlan.tracks.map((item) => item.relativeDirectory)).size
        + " · в «" + (destination.name || "") + "»"
    });
    void saveBackupToDataFolder(createLibraryBackup({ tracks, playlists, genreLearningExamples })).catch(() => {});
  } catch (error) {
    showExportProgress({ state: "error", done: exported.length, total: exportPlan.tracks.length, title: "Остановлено",
      detail: error.message + ". Уже записанные копии остаются в папке." });
    setModelStatus("Экспорт прерван", "error");
    toast("Экспорт остановлен: " + error.message + ". Уже записанные копии остаются в выбранной папке.", "error");
  }
}

function wireColumnReordering() {
  const header = document.querySelector(".track-table thead");
  header.addEventListener("dragstart", (event) => {
    if (event.target.closest(".column-resize-handle")) {
      event.preventDefault();
      return;
    }
    const cell = event.target.closest("th[data-column]");
    if (!cell) return;
    draggedColumnId = cell.dataset.column;
    cell.classList.add("column-drag-source");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", draggedColumnId);
  });
  header.addEventListener("dragover", (event) => {
    if (event.target.closest(".column-resize-handle")) return;
    const cell = event.target.closest("th[data-column]");
    if (!cell || !draggedColumnId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    cell.classList.add("column-drop-target");
  });
  header.addEventListener("dragleave", (event) => event.target.closest("th[data-column]")?.classList.remove("column-drop-target"));
  header.addEventListener("drop", (event) => {
    if (event.target.closest(".column-resize-handle")) return;
    const cell = event.target.closest("th[data-column]");
    if (!cell || !draggedColumnId) return;
    event.preventDefault();
    const source = draggedColumnId;
    const destination = cell.dataset.column;
    const from = trackColumnOrder.indexOf(source);
    const to = trackColumnOrder.indexOf(destination);
    if (from >= 0 && to >= 0 && from !== to) {
      trackColumnOrder.splice(from, 1);
      trackColumnOrder.splice(to, 0, source);
      applyTrackColumnOrder();
      try {
        localStorage.setItem(TRACK_COLUMN_ORDER_KEY, JSON.stringify(trackColumnOrder));
        elements.columnReorderStatus.textContent = "Порядок колонок сохранён.";
      } catch {
        elements.columnReorderStatus.textContent = "Порядок колонок применён только до закрытия вкладки.";
      }
    }
    header.querySelectorAll(".column-drop-target, .column-drag-source").forEach((item) => item.classList.remove("column-drop-target", "column-drag-source"));
    draggedColumnId = null;
  });
  header.addEventListener("dragend", () => {
    header.querySelectorAll(".column-drop-target, .column-drag-source").forEach((item) => item.classList.remove("column-drop-target", "column-drag-source"));
    draggedColumnId = null;
  });
  header.addEventListener("keydown", (event) => {
    if (!event.shiftKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    if (event.target.closest(".column-resize-handle")) return;
    const cell = event.target.closest("th[data-column]");
    if (!cell) return;
    event.preventDefault();
    moveTrackColumn(cell.dataset.column, event.key === "ArrowLeft" ? -1 : 1);
  });
}

function wireGenrePickers() {
  document.addEventListener("pointerdown", (event) => {
    if (!inlineGenreEditor) return;
    const bounds = inlineGenreEditor.element.getBoundingClientRect();
    if (event.clientX >= bounds.right - 22 && event.clientY >= bounds.bottom - 22) {
      inlineGenreEditor.resizePointerId = event.pointerId;
    }
  }, true);
  document.addEventListener("pointerup", (event) => {
    if (inlineGenreEditor?.resizePointerId !== event.pointerId) return;
    inlineGenreEditor.ignoreDismissPointerId = event.pointerId;
    inlineGenreEditor.resizePointerId = null;
  }, true);
  document.addEventListener("input", (event) => {
    const searchInput = event.target.closest("[data-genre-search]");
    if (!searchInput) return;
    renderGenreSearchResults(searchInput.closest("[data-genre-picker]"), searchInput.value);
  });
  document.addEventListener("click", async (event) => {
    const releasedResizeHandle = inlineGenreEditor?.ignoreDismissPointerId === event.pointerId;
    if (releasedResizeHandle) inlineGenreEditor.ignoreDismissPointerId = null;
    if (event.target.closest("[data-confirm-source]") && inlineGenreEditor) {
      const editor = inlineGenreEditor.element;
      const track = tracks.find((item) => item.id === inlineGenreEditor.trackId);
      if (!track) return;
      await confirmSourceGenre(track);
      renderGenrePicker("primary", track.genre, "Не размечен", editor, "inline", true);
      renderGenrePicker("secondary", track.genreSecondary, "Без второго жанра", editor, "inline", Boolean(track.genre));
      editor.querySelector(".genre-source-confirm")?.replaceWith(document.createRange().createContextualFragment(renderSourceConfirm(track)));
      updateInlineGenreLearningAction();
      return;
    }
    const saveInlineLearningButton = event.target.closest("[data-inline-genre-save-learning]");
    if (saveInlineLearningButton && inlineGenreEditor) {
      const editor = inlineGenreEditor.element;
      const track = tracks.find((item) => item.id === inlineGenreEditor.trackId);
      const primary = editor.querySelector('[data-genre-select="primary"]')?.value || "";
      const secondary = editor.querySelector('[data-genre-select="secondary"]')?.value || "";
      if (!track || saveInlineLearningButton.disabled) return;
      await setTrackAcapella(track, editor.querySelector("[data-inline-acapella]")?.checked === true);
      await setTrackGenre(track, primary, secondary);
      if (await rememberTrackGenre(track)) closeInlineGenreEditor();
      return;
    }
    const saveInlineGenreButton = event.target.closest("[data-inline-genre-save]");
    if (saveInlineGenreButton && inlineGenreEditor) {
      const editor = inlineGenreEditor.element;
      const track = tracks.find((item) => item.id === inlineGenreEditor.trackId);
      const primary = editor.querySelector('[data-genre-select="primary"]')?.value || "";
      const secondary = editor.querySelector('[data-genre-select="secondary"]')?.value || "";
      const acapella = editor.querySelector("[data-inline-acapella]")?.checked === true;
      closeInlineGenreEditor();
      if (track) void setTrackAcapella(track, acapella).then(() => setTrackGenre(track, primary, secondary));
      return;
    }
    if (event.target.closest("[data-inline-genre-clear]") && inlineGenreEditor) {
      const editor = inlineGenreEditor.element;
      editor.querySelectorAll("[data-genre-select]").forEach((select) => { select.value = ""; });
      renderGenrePicker("primary", "", "Не размечен", editor, "inline", true);
      renderGenrePicker("secondary", "", "Без второго жанра", editor, "inline", false);
      updateInlineGenreLearningAction();
      return;
    }
    if (event.target.closest("[data-inline-genre-close], [data-inline-genre-cancel]")) {
      closeInlineGenreEditor(true);
      return;
    }

    const expandButton = event.target.closest("[data-genre-expand]");
    if (expandButton) {
      const group = document.getElementById(expandButton.dataset.genreExpand);
      if (!group) return;
      group.hidden = !group.hidden;
      expandButton.setAttribute("aria-expanded", String(!group.hidden));
      return;
    }

    const pairButton = event.target.closest("[data-genre-pair]");
    if (pairButton && inlineGenreEditor) {
      applyGenrePair(inlineGenreEditor.element, pairButton.dataset.primary, pairButton.dataset.secondary);
      return;
    }
    const choiceButton = event.target.closest("[data-genre-choice]");
    if (choiceButton) {
      const field = choiceButton.dataset.genreChoice;
      const picker = choiceButton.closest("[data-genre-picker]");
      const select = picker?.querySelector("[data-genre-select]");
      if (!select || select.disabled) return;
      const value = choiceButton.dataset.genreValue || "";
      if (value && !Array.from(select.options).some(option => option.value === value)) {
        select.add(new Option(value, value));
      }
      select.value = value;
      const inlineEditor = choiceButton.closest(".inline-genre-editor");
      if (inlineEditor) {
        const primary = inlineEditor.querySelector('[data-genre-select="primary"]');
        const secondary = inlineEditor.querySelector('[data-genre-select="secondary"]');
        if (field === "primary" && (!primary.value || primary.value === secondary.value)) secondary.value = "";
        renderGenrePicker("primary", primary.value, "Не размечен", inlineEditor, "inline", true);
        renderGenrePicker("secondary", secondary.value, "Без второго жанра", inlineEditor, "inline", Boolean(primary.value));
        const menu = picker.querySelector(".genre-picker-menu");
        menu.hidden = true;
        picker.querySelector(".genre-picker-trigger").setAttribute("aria-expanded", "false");
        updateInlineGenreLearningAction();
        return;
      }
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }

    const trigger = event.target.closest("[data-genre-picker] .genre-picker-trigger");
    if (trigger) {
      const picker = trigger.closest("[data-genre-picker]");
      const menu = picker.querySelector(".genre-picker-menu");
      const wasHidden = menu.hidden;
      document.querySelectorAll(".genre-picker-menu").forEach((otherMenu) => { otherMenu.hidden = true; });
      document.querySelectorAll(".genre-picker-trigger").forEach((otherTrigger) => otherTrigger.setAttribute("aria-expanded", "false"));
      menu.hidden = !wasHidden;
      trigger.setAttribute("aria-expanded", String(!menu.hidden));
      return;
    }

    if (!event.target.closest(".genre-picker")) {
      document.querySelectorAll(".genre-picker-menu").forEach((menu) => { menu.hidden = true; });
      document.querySelectorAll(".genre-picker-trigger").forEach((button) => button.setAttribute("aria-expanded", "false"));
    }
    // The genre editor closes only via ×, «Отмена», Esc or save: a stray click elsewhere must not throw away a half-made choice.
  });
  document.addEventListener("keydown", (event) => {
    const searchInput = event.target.closest?.("[data-genre-search]");
    if (event.key === "Escape" && searchInput?.value) {
      searchInput.value = "";
      renderGenreSearchResults(searchInput.closest("[data-genre-picker]"), "");
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape" && inlineGenreEditor && !byId("track-dialog").open) closeInlineGenreEditor(true);
    // 1-4 pick one of the offered answers while the genre editor is open (not while typing in the search box)
    if (inlineGenreEditor && /^[1-4]$/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey
      && !event.target.closest?.("input, textarea, select")) {
      const pair = inlineGenreEditor.element.querySelector('[data-genre-pair="' + (Number(event.key) - 1) + '"]');
      if (pair) {
        event.preventDefault();
        applyGenrePair(inlineGenreEditor.element, pair.dataset.primary, pair.dataset.secondary);
      }
    }
  });
  window.addEventListener("resize", positionInlineGenreEditor);
  window.addEventListener("scroll", positionInlineGenreEditor, true);
}

function wireTrackDialogInteractions() {
  const dialog = byId("track-dialog");
  const handle = dialog.querySelector(".signal-panel-top");
  let drag = null;

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button, input, select, a")) return;
    const bounds = dialog.getBoundingClientRect();
    dialog.style.left = bounds.left + "px";
    dialog.style.top = bounds.top + "px";
    dialog.style.transform = "none";
    dialog.dataset.positioned = "true";
    drag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - bounds.left,
      offsetY: event.clientY - bounds.top
    };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add("is-dragging-track-dialog");
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const bounds = dialog.getBoundingClientRect();
    dialog.style.left = Math.max(0, Math.min(window.innerWidth - bounds.width, event.clientX - drag.offsetX)) + "px";
    dialog.style.top = Math.max(0, Math.min(window.innerHeight - bounds.height, event.clientY - drag.offsetY)) + "px";
  });
  const endDrag = (event) => {
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    drag = null;
    document.body.classList.remove("is-dragging-track-dialog");
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  window.addEventListener("resize", () => {
    if (!dialog.open || drag || dialog.dataset.positioned !== "true") return;
    const bounds = dialog.getBoundingClientRect();
    dialog.style.left = Math.max(0, Math.min(window.innerWidth - bounds.width, bounds.left)) + "px";
    dialog.style.top = Math.max(0, Math.min(window.innerHeight - bounds.height, bounds.top)) + "px";
  });
}

// Files and folders can be dropped anywhere in the main window; windows with their own drop zone (the converter) are left alone.
async function collectDroppedFiles(dataTransfer) {
  const dropped = Array.from(dataTransfer.items ?? []).filter((item) => item.kind === "file").map((item) => ({
    handle: typeof item.getAsFileSystemHandle === "function" ? item.getAsFileSystemHandle().catch(() => null) : Promise.resolve(null),
    file: item.getAsFile()
  }));
  const files = [];
  const walk = async (handle, folder) => {
    if (handle.kind === "file") files.push({ file: await handle.getFile(), sourceFileHandle: handle, relativePath: (folder ? folder + "/" : "") + handle.name });
    else for await (const child of handle.values()) await walk(child, (folder ? folder + "/" : "") + handle.name);
  };
  for (const item of dropped) {
    const handle = await item.handle;
    if (handle) await walk(handle, "");
    else if (item.file) files.push({ file: item.file, relativePath: item.file.name });
  }
  return files;
}

function wireFileDrop() {
  const overlay = document.createElement("div");
  overlay.className = "file-drop-overlay";
  overlay.hidden = true;
  overlay.innerHTML = "<strong>Отпусти, чтобы добавить треки</strong><span>Файлы и папки с аудио попадут в список анализа</span>";
  document.body.append(overlay);
  const isFileDrag = (event) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const ownsDrops = (event) => Boolean(event.target.closest?.("dialog[open], .conv-drop"));
  let depth = 0;
  const hide = () => { depth = 0; overlay.hidden = true; };
  document.addEventListener("dragenter", (event) => {
    if (!isFileDrag(event) || ownsDrops(event)) return;
    depth += 1;
    overlay.hidden = false;
  });
  document.addEventListener("dragleave", (event) => {
    if (!isFileDrag(event)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.hidden = true;
  });
  // Nothing dropped on the window may navigate it: a dragged link would otherwise open a web site inside the program's window,
  // where that site could call the program's own functions (pywebview.api). Files are handled below, everything else ignored.
  document.addEventListener("dragover", (event) => {
    event.preventDefault(); // without this the browser would open the dropped file or link instead
    if (!isFileDrag(event)) return;
    if (ownsDrops(event)) overlay.hidden = true;
  });
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    if (!isFileDrag(event)) return;
    hide();
    if (ownsDrops(event)) return;
    // the desktop app learns the dropped files' full paths from WebView2 (only during the drop itself), so their originals can be
    // moved to the Recycle Bin after export like picked files
    const withPaths = desktopShell && typeof window.chrome?.webview?.postMessageWithAdditionalObjects === "function"
      && typeof window.pywebview?.api?.dropped_audio_records === "function";
    if (withPaths) window.chrome.webview.postMessageWithAdditionalObjects("FilesDropped", event.dataTransfer.files);
    void collectDroppedFiles(event.dataTransfer).then(async (files) => {
      if (withPaths && files.length) {
        const records = await window.pywebview.api.dropped_audio_records().catch(() => []);
        for (const item of files) {
          const record = records.find((entry) => entry.name === item.file.name && Number(entry.size) === item.file.size);
          if (record) Object.assign(item, { sourcePath: record.sourcePath, token: record.token });
        }
      }
      if (files.length) ingestFiles(files);
    }).catch((error) => toast("Не удалось прочитать перетащенные файлы: " + error.message, "error"));
  });
  window.addEventListener("blur", hide);
}

// Collections of the left shelf for the mastering window: genre folders, main genres, sets and the tracks ticked in the list.
const masteringLibrary = {
  imported: () => tracks.filter((track) => !track.djVirtual && !track.djPreview),
  current: () => visibleTracks().filter(listedInView),
  replaced(record, { size, lastModified }) {
    for (const track of tracks) {
      if (!record.sourcePath || track.sourcePath !== record.sourcePath) continue;
      dropCachedMedia(track.id);
      track.fileSize = size;
      track.lastModified = lastModified;
      track.importToken = record.token;
      if (!track.djVirtual) {
        track.linkedMedia = true;
        mediaFileIds.add(track.id);
        void saveTrack(track);
      }
    }
  },
  collections() {
    const list = [
      { key: "all", label: t("Все треки"), count: this.imported().length },
      { key: "current", label: t("Текущий треклист"), count: this.current().length },
    ];
    if (selectedForSet.size) list.push({ key: "selected", label: t("Отмеченные треки"), count: selectedForSet.size });
    for (const [family, folders] of groupLibraryFolders()) {
      if (family !== "Other" && folders.length > 1) list.push({ key: "family:" + family, label: family + " · " + t("все поджанры"), count: folders.reduce((sum, folder) => sum + folder.fileCount, 0) });
      for (const folder of folders) list.push({ key: "genre:" + normalizeGenreFolder(folder.path), label: folder.name.split(" - ").map(canonicalGenreName).join(" - "), count: folder.fileCount });
    }
    for (const playlist of playlists) list.push({ key: "playlist:" + playlist.id, label: t("Плейлист") + " · " + playlist.name, count: playlist.trackIds.length + (playlist.libraryEntries?.length ?? 0) });
    return list;
  },
  async items(key) {
    const fromBase = (path, name, size) => ({ name, size, key: path, record: () => openDjBaseFile(path) });
    const fromTrack = (track) => ({
      name: track.fileName || track.title || track.id, key: track.sourcePath || track.djBasePath || track.id, size: track.fileSize,
      record: track.djBasePath ? () => openDjBaseFile(track.djBasePath)
        : track.sourcePath && window.pywebview?.api?.reopen_audio_file ? () => window.pywebview.api.reopen_audio_file(track.sourcePath) : null,
      load: async () => {
        const file = await loadTrackMedia(track.id);
        if (!file) throw new Error("Аудиофайл трека не найден: добавь его в библиотеку заново.");
        return file;
      },
    });
    if (key === "all") return this.imported().map(fromTrack);
    if (key === "current") return this.current().map(fromTrack);
    if (key === "selected") return tracks.filter((track) => selectedForSet.has(track.id)).map(fromTrack);
    if (key.startsWith("playlist:")) {
      const playlist = playlists.find((item) => item.id === key.slice(9));
      if (!playlist) return [];
      const byId = new Map(tracks.map((track) => [track.id, track]));
      return [...playlist.trackIds.map((id) => byId.get(id)).filter(Boolean).map(fromTrack),
        ...(playlist.libraryEntries ?? []).map((entry) => fromBase(entry.path, entry.path.split(/[\\/]/).pop(), ""))];
    }
    const folders = key.startsWith("family:") ? groupLibraryFolders().get(key.slice(7)) ?? []
      : libraryFolders.filter((folder) => "genre:" + normalizeGenreFolder(folder.path) === key);
    const paths = new Set(folders.map((folder) => folder.path));
    if (djBaseConfigured()) return djBase.files.filter((entry) => paths.has(entry.folder)).map((entry) => fromBase(entry.path, entry.name, entry.size));
    const files = [];
    for (const folder of folders) for (const file of (await loadFolderFiles(folder.path)).files) files.push({ name: file.name, size: file.size, key: folder.path + "/" + file.name, handle: file.handle, load: () => file.handle.getFile() });
    return files;
  }
};

function wireEvents() {
  initTrackMastering({ toast, escapeHtml, library: masteringLibrary, cpuBudget: selectedCpuThreads, parallelism: selectedTrackConcurrency });
  byId("library-shelf").addEventListener("dragstart", (event) => {
    const item = event.target.closest?.("[data-playlist], .genre-item[data-filter]");
    if (!item) return;
    event.dataTransfer.setData(COLLECTION_MIME, item.dataset.playlist ? "playlist:" + item.dataset.playlist : item.dataset.filter);
    event.dataTransfer.effectAllowed = "copy";
  });
  initAudioConverter({
    toast, escapeHtml, confirmAction, findInExplorer: (fileName, details = {}) => findTrackInExplorer({ fileName, sourcePath: details.sourcePath, fileSize: details.size, relativePath: details.relativePath, libraryRoot: details.relativePath ? libraryDirectory?.name : undefined, quiet: true }), getLibraryFolders: () => libraryFolders,
    ensureLibraryAccess: async () => libraryDirectoryAccess === "granted" || await refreshLibraryFolders({ requestPermission: true }),
    listFolderFiles: async (path) => (await loadFolderFiles(path)).files,
    base: {
      path: () => djBase.path,
      folders: () => libraryFolders,
      // convertible files of one base folder (null = the whole base); `everything` is the whole base (kept for reading formats)
      files: (folder, { everything = false } = {}) => djBase.files
        .filter((entry) => (!folder || entry.folder === folder) && (everything ? isSupportedAudioFile({ name: entry.name }) : isConvertibleInput(entry.name)))
        .map((entry) => ({ name: entry.name, size: entry.size, folder: entry.folder, djEntry: entry }))
        .sort((first, second) => (first.folder + "/" + first.name).localeCompare(second.folder + "/" + second.name, undefined, { numeric: true })),
      loadFile: async (entry) => fetchDesktopAudioFile(await openDjBaseFile(entry.path)),
      readFormat: async (entry) => readAudioFormat(await fetchDesktopAudioPrefix(await openDjBaseFile(entry.path), 262144)),
      // files replaced by the converter: the genre tabs show the new files
      changed: async () => {
        await loadDjBase();
        if (folderView?.fromIndex) await openFolderView(folderView.paths, folderView.path);
      }
    }
  });
  spectrumView = initSpectrumView({
    post: postAudio, loadFile: (track) => loadTrackMedia(track.id), toast, escapeHtml,
    onResult: (track) => { scheduleTrackSave(track); updateTrackQualityCells(track); }
  });
  byId("scan-quality-button").addEventListener("click", scanSelectionOrVisible);
  wireColumnReordering();
  wireColumnVisibility();
  wireFolderView();
  wireTagsDialog();
  fitWorkspaceToPlayer();
  wireSettings();
  void initAccount({ toast }).then(initSupport);
  initUpdateNotice();
  initAppSettings();
  byId("stop-catalogue").addEventListener("click", () => {
    if (activeAnalysisController) networkStopped.add(activeAnalysisController.signal);
    catalogue.stop();
  });
  initKeyHealth(() => openAppSettings("sources"));
  window.addEventListener("oa:access-restored", () => { if (!sourceKeys.loaded) void refreshSourceSettings(); });
  initSpectrumMeter(player, () => Number(elements.globalVolume.value)); // the mini analyser under the volume slider
  initDialogWindows();
  wireColumnResizing();
  wireWorkflowResize();
  wireGenrePickers();
  wireTrackDialogInteractions();
  wireActionTooltips();
  syncAnalysisSourceControls();
  elements.autoSaveGenreMemory.checked = autoSaveGenreMemory;
  for (const [input, source] of [
    [elements.sourceLocalEnabled, "local"],
    [elements.sourceBeatportEnabled, "beatport"],
    [elements.sourceSpotifyEnabled, "spotify"],
    [elements.sourceWebEnabled, "web"],
    [elements.sourceAcoustidEnabled, "acoustid"]
  ]) {
    input.addEventListener("change", () => saveAnalysisSourcePreference(source, input.checked));
  }
  for (const name of Object.keys(KEY_LABELS)) {
    byId(name + "-key-save").addEventListener("click", () => {
      const value = byId(name + "-key-input").value.trim();
      if (!value) toast("Вставь ключ " + KEY_LABELS[name] + " в поле.", "warning");
      else void saveSourceKey(name, value);
    });
    byId(name + "-key-remove").addEventListener("click", () => void saveSourceKey(name, ""));
  }
  byId("google-login-panel").hidden = true; // the search no longer uses Google, so there is nothing to sign in to
  const renderGoogleStatus = async () => {
    const api = window.pywebview?.api;
    if (typeof api?.google_status !== "function") return;
    const status = await api.google_status().catch(() => null);
    const pill = byId("google-login-status");
    pill.textContent = status?.signed_in ? "вход выполнен" : "не выполнен";
    pill.dataset.state = status?.signed_in ? "connected" : "disconnected";
  };
  window.addEventListener("pywebviewready", () => void renderGoogleStatus());
  if (window.pywebview?.api) void renderGoogleStatus();
  byId("google-login").addEventListener("click", async () => {
    const api = window.pywebview?.api;
    if (typeof api?.google_login !== "function") return;
    const button = byId("google-login");
    button.disabled = true;
    toast("Открыл окно Google: войди в аккаунт, окно закроется само.");
    try {
      const state = await api.google_login();
      toast(state === "signed_in" ? "Вход в Google выполнен: поиск будет реже упираться в капчу." : "Окно Google закрыто без входа.", state === "signed_in" ? "success" : "warning");
    } catch (error) {
      toast("Не удалось открыть вход в Google: " + error.message, "error");
    } finally {
      button.disabled = false;
      void renderGoogleStatus();
    }
  });
  elements.autoSaveGenreMemory.addEventListener("change", () => {
    autoSaveGenreMemory = elements.autoSaveGenreMemory.checked;
    try {
      localStorage.setItem(AUTO_SAVE_GENRE_MEMORY_KEY, String(autoSaveGenreMemory));
    } catch {
      toast("Настройка сохранения действует только до закрытия окна.", "warning");
    }
    render();
    toast(autoSaveGenreMemory
      ? "Автосохранение включено. Уверенные результаты будут добавляться в память после анализа."
      : "Автосохранение выключено. Жанры попадут в память только после «Подтвердить жанры».");
  });
  const savedVolumeText = localStorage.getItem("the-roll-master-volume");
  const savedVolume = savedVolumeText === null ? .8 : Number(savedVolumeText);
  setMasterVolume(Number.isFinite(savedVolume) ? savedVolume : .8);
  const trackChoices = Array.from({ length: 16 }, (_, index) => index + 1);
  elements.computeThreads.innerHTML = '<option value="auto">Определяю потоки CPU…</option>';
  elements.computeThreads.disabled = true;
  elements.trackConcurrency.innerHTML = '<option value="auto">Авто · до 4 треков</option>'
    + trackChoices.map((count) => '<option value="' + count + '">' + count + " " + (count === 1 ? "трек" : count < 5 ? "трека" : "треков") + "</option>").join("");
  const savedConcurrency = localStorage.getItem("the-roll-track-concurrency") ?? localStorage.getItem("the-roll-cpu-threads");
  elements.trackConcurrency.value = savedConcurrency === "auto" || trackChoices.includes(Number(savedConcurrency)) ? savedConcurrency : "auto";
  void refreshCpuAvailability();
  const savedMode = localStorage.getItem("the-roll-genre-compute-mode");
  setComputeMode(["auto", "gpu", "cpu"].includes(savedMode) ? savedMode : "auto", false);
  void refreshGpuAvailability();
  void refreshSourceSettings();
  window.addEventListener("message", async (event) => {
    if (event.origin !== window.location.origin || event.data?.type !== "the-roll:spotify-auth") return;
    const settings = await refreshSourceSettings();
    if (event.data.result === "connected" && settings?.spotify_connected) {
      finishSpotifyConnection();
    } else if (settings?.spotify_auth_flow_state === "failed") {
      spotifyAuthPending = false;
      spotifyConnectionPollToken += 1;
    } else {
      setSourceFeedback("Вход Spotify не завершился. Проверь redirect URI приложения и повтори попытку.", true);
    }
  });
  // the sources live in Settings -> Sources now: their statuses refresh each time that tab opens
  document.addEventListener("oa:settings-tab", (event) => {
    if (event.detail === "sources") void Promise.all([refreshSourceSettings(), refreshSpotifyBrowsers()]);
  });
  elements.spotifyBrowserSelect.addEventListener("change", () => {
    localStorage.setItem("the-roll-spotify-browser", elements.spotifyBrowserSelect.value);
  });
  window.addEventListener("focus", () => void refreshSpotifyStatusAfterReturn());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshSpotifyStatusAfterReturn();
  });
  elements.connectSpotify.addEventListener("click", connectSpotify);
  elements.disconnectSpotify.addEventListener("click", disconnectSpotify);
  wireSourceInfo();
  byId("workflow-add-files").addEventListener("click", chooseAudioFiles);
  byId("workflow-add-folder").addEventListener("click", importDirectory);
  byId("choose-files").addEventListener("click", chooseAudioFiles);
  elements.chooseLibrary.addEventListener("click", chooseLibraryDirectory);
  byId("library-directory-hint-close").addEventListener("click", () => {
    try { localStorage.setItem(EXPORT_HINT_CLOSED_KEY, "1"); } catch { /* the hint simply shows again next time */ }
    byId("library-directory-hint").hidden = true;
  });
  elements.refreshLibrary.addEventListener("click", () => (djBaseConfigured() ? loadDjBase({ showResult: true }) : refreshLibraryFolders({ requestPermission: true, showResult: true })));
  elements.exportLibrary.addEventListener("click", exportPreparedLibrary);
  byId("export-progress-close").addEventListener("click", () => { byId("export-progress").hidden = true; });
  byId("export-progress-open").addEventListener("click", (event) => {
    window.pywebview?.api?.open_folder?.(event.currentTarget.dataset.folder).catch((error) => toast("Не удалось открыть папку: " + error.message, "error"));
  });
  elements.exportRekordbox.addEventListener("click", () => void exportAutoCues());
  byId("choose-rekordbox-xml").addEventListener("click", () => void chooseRekordboxXml());
  byId("clear-rekordbox-xml").addEventListener("click", () => setRekordboxXmlPath(""));
  renderRekordboxTarget();
  byId("export-preview-cancel").addEventListener("click", () => elements.exportPreviewDialog.close("cancel"));
  byId("export-preview-cancel-icon").addEventListener("click", () => elements.exportPreviewDialog.close("cancel"));
  elements.exportPreviewAccept.addEventListener("click", () => elements.exportPreviewDialog.close("confirm"));
  const closeDuplicates = (value) => () => elements.exportDuplicatesDialog.close(value);
  byId("export-duplicates-skip").addEventListener("click", closeDuplicates("skip"));
  byId("export-duplicates-overwrite").addEventListener("click", closeDuplicates("overwrite"));
  byId("export-duplicates-cancel").addEventListener("click", closeDuplicates("cancel"));
  byId("export-duplicates-close").addEventListener("click", closeDuplicates("cancel"));
  byId("open-export-log").addEventListener("click", openExportLog);
  byId("export-log-close").addEventListener("click", () => elements.exportLogDialog.close());
  elements.exportPreviewDialog.addEventListener("click", (event) => {
    if (event.target === elements.exportPreviewDialog) elements.exportPreviewDialog.close("cancel");
  });
  byId("open-local-data").addEventListener("click", openLocalDataDialog);
  elements.authorPackLoad.addEventListener("click", () => void transferGenres("author"));
  byId("author-pack-unload").addEventListener("click", async () => {
    if (await confirmAction("Удалить с устройства модель и данные автора? Ваши примеры и исправления останутся.", "Выгрузить модель автора", { destructive: true })) {
      await transferGenres("unload");
    }
  });
  document.addEventListener("oa:account-changed", () => {
    resetAuthorLab();
    byId("genre-transfer-status").textContent = "";
  });
  elements.localDataDialog.addEventListener("close", resetAuthorLab);
  byId("author-prepare").addEventListener("click", () => void authorLabAction("prepare"));
  byId("author-publish").addEventListener("click", () => void authorLabAction("publish"));
  byId("export-genre-database").addEventListener("click", () => void transferGenres("export"));
  byId("import-genre-database").addEventListener("click", () => byId("genre-database-input").click());
  byId("genre-database-input").addEventListener("change", () => {
    const [file] = byId("genre-database-input").files ?? [];
    byId("genre-database-input").value = "";
    if (file) void transferGenres("import", file);
  });
  elements.editSelectedGenres.addEventListener("click", openBulkGenreDialog);
  elements.useSelectedLocalGenres.addEventListener("click", () => void useSelectedLocalTrackGenres());
  elements.confirmSelectedGenres.addEventListener("click", () => void confirmSelectedTrackGenres());
  elements.bulkGenreApply.addEventListener("click", () => void applyBulkGenreSelection());
  elements.saveGenreLearning.addEventListener("click", () => void rememberTrackGenre(selectedTrack()));
  byId("bulk-genre-close").addEventListener("click", () => elements.bulkGenreDialog.close("cancel"));
  byId("bulk-genre-cancel").addEventListener("click", () => elements.bulkGenreDialog.close("cancel"));
  byId("bulk-genre-reset").addEventListener("click", () => {
    elements.bulkGenreDialog.querySelectorAll("[data-genre-select]").forEach((select) => { select.value = ""; });
    renderGenrePicker("primary", "", "Выбери жанр", elements.bulkGenreDialog, "bulk", true);
    renderGenrePicker("secondary", "", "Без поджанра", elements.bulkGenreDialog, "bulk", false);
    elements.bulkGenreApply.disabled = true;
  });
  elements.bulkGenreDialog.addEventListener("click", (event) => {
    if (event.target === elements.bulkGenreDialog) elements.bulkGenreDialog.close("cancel");
  });
  elements.bulkGenreDialog.addEventListener("change", (event) => {
    const primary = elements.bulkGenreDialog.querySelector('[data-genre-select="primary"]');
    const secondary = elements.bulkGenreDialog.querySelector('[data-genre-select="secondary"]');
    if (event.target !== primary && event.target !== secondary) return;
    if (event.target === primary && (!primary.value || secondary.value === primary.value)) secondary.value = "";
    const menu = event.target.closest(".genre-picker")?.querySelector(".genre-picker-menu");
    const trigger = event.target.closest(".genre-picker")?.querySelector(".genre-picker-trigger");
    if (menu) menu.hidden = true;
    if (trigger) trigger.setAttribute("aria-expanded", "false");
    renderGenrePicker("primary", primary.value, "Выбери жанр", elements.bulkGenreDialog, "bulk", true);
    renderGenrePicker("secondary", secondary.value, "Без поджанра", elements.bulkGenreDialog, "bulk", Boolean(primary.value));
    elements.bulkGenreApply.disabled = !primary.value;
  });
  elements.deleteOriginals.addEventListener("change", async () => {
    if (!elements.deleteOriginals.checked) {
      renderWorkflow();
      return;
    }
    const candidates = tracks.filter((track) => !track.hiddenInList && hasTrackMedia(track.id) && canRemoveOriginal(track))
      .map((track) => ({ track }));
    try {
      await requestOriginalDeletionAccess(candidates);
    } catch (error) {
      elements.deleteOriginals.checked = false;
      toast("Удаление оригиналов не включено: " + error.message, "warning");
    }
    renderWorkflow();
  });
  elements.repeatSelected.addEventListener("click", repeatSelectedTasks);
  elements.analysisOptions.addEventListener("change", renderWorkflow);
  elements.computeMode.addEventListener("click", (event) => {
    const button = event.target.closest("[data-compute-mode]");
    if (button && !button.disabled) setComputeMode(button.dataset.computeMode);
  });
  elements.computeThreads.addEventListener("change", () => {
    localStorage.setItem("the-roll-cpu-core-count", elements.computeThreads.value);
    configureGenreComputeMode(selectedComputeMode(), selectedGenreCpuThreads(), selectedGenreWorkerCount());
    configureAudioAnalysisWorkers(selectedAudioWorkerCount());
    syncComputeThreads();
  });
  elements.trackConcurrency.addEventListener("change", () => {
    localStorage.setItem("the-roll-track-concurrency", elements.trackConcurrency.value);
    configureGenreComputeMode(selectedComputeMode(), selectedGenreCpuThreads(), selectedGenreWorkerCount());
    configureAudioAnalysisWorkers(selectedAudioWorkerCount());
    syncComputeThreads();
  });
  elements.fileInput.addEventListener("change", () => {
    const files = Array.from(elements.fileInput.files || []).map((file) => ({ file, relativePath: file.name }));
    ingestFiles(files);
    elements.fileInput.value = "";
  });
  elements.folderInput.addEventListener("change", () => {
    const files = Array.from(elements.folderInput.files || []).map((file) => ({ file, relativePath: file.webkitRelativePath || file.name }));
    ingestFiles(files);
    elements.folderInput.value = "";
  });
  wireFileDrop();

  elements.analyzeButton.addEventListener("click", () => void runAnalyzeButton());
  byId("reanalyze-track").addEventListener("click", repeatSelectedTasks);
  byId("edit-selected-track").addEventListener("click", () => openTrackDialog());
  elements.search.addEventListener("input", () => {
    searchText = elements.search.value.trim().toLowerCase();
    renderRows();
  });
  elements.sort.addEventListener("change", () => {
    sortKey = elements.sort.value;
    sortDirection = 1;
    heldTrackOrder = null;
    renderRows();
  });
  document.querySelectorAll(".sort-heading[data-sort]").forEach((button) => button.addEventListener("click", () => {
    heldTrackOrder = null;
    const nextSort = button.dataset.sort;
    if (sortKey === nextSort) sortDirection *= -1;
    else {
      sortKey = nextSort;
      sortDirection = 1;
    }
    elements.sort.value = sortKey;
    renderRows();
  }));
  // one repaint check per frame, however many scroll events the glide produces
  let scrollFrame = 0;
  elements.trackScroll.addEventListener("scroll", () => {
    lastTrackScrollAt = performance.now();
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; onTrackScroll(); });
  }, { passive: true });
  smoothScroll(elements.trackScroll);
  document.querySelectorAll(".shelf-scroll, .library-main").forEach(smoothScroll);
  elements.trackRows.addEventListener("click", (event) => {
    const contextButton = event.target.closest("[data-track-menu]");
    if (contextButton) {
      event.preventDefault();
      event.stopPropagation();
      const bounds = contextButton.getBoundingClientRect();
      openTrackContextMenu(contextButton.dataset.trackMenu, bounds.left, bounds.bottom);
      return;
    }
    const checkCell = event.target.closest(".check-cell");
    const clickedCheckbox = event.target.closest("[data-select-track]");
    const checkbox = clickedCheckbox || checkCell?.querySelector("[data-select-track]");
    if (checkCell && checkbox) {
      if (!clickedCheckbox) {
        event.preventDefault();
        checkbox.checked = !checkbox.checked;
      }
      const id = checkbox.dataset.selectTrack;
      // Shift+click marks (or clears) every track between the previous click and this one.
      const ids = event.shiftKey && lastCheckedTrackId ? visibleTracks().map((item) => item.id) : [];
      const from = ids.indexOf(lastCheckedTrackId);
      const to = ids.indexOf(id);
      const range = from >= 0 && to >= 0 ? ids.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
      for (const rangeId of range) {
        if (checkbox.checked) selectedForSet.add(rangeId);
        else selectedForSet.delete(rangeId);
      }
      lastCheckedTrackId = id;
      renderRows();
      return;
    }
    const removeGenreButton = event.target.closest("[data-remove-genre]");
    if (removeGenreButton) {
      const owner = tracks.find((item) => item.id === removeGenreButton.closest("tr[data-track]")?.dataset.track);
      if (owner?.genre) {
        // removing the genre moves the sub-genre up; removing the sub-genre keeps the genre
        if (removeGenreButton.dataset.removeGenre === "secondary") void setTrackGenre(owner, owner.genre, "");
        else void setTrackGenre(owner, owner.genreSecondary || "", "");
      }
      return;
    }
    const swapGenreButton = event.target.closest("[data-swap-genre]");
    if (swapGenreButton) {
      const swapped = tracks.find((item) => item.id === swapGenreButton.closest("tr[data-track]")?.dataset.track);
      if (swapped?.genre && swapped.genreSecondary) void setTrackGenre(swapped, swapped.genreSecondary, swapped.genre);
      return;
    }
    const genreButton = event.target.closest("[data-edit-genre]");
    if (genreButton) {
      const row = genreButton.closest("tr[data-track]");
      if (row) openInlineGenreEditor(row.dataset.track, genreButton);
      return;
    }
    const waveform = event.target.closest("canvas[data-waveform-track]");
    if (waveform) {
      const trackId = waveform.dataset.waveformTrack;
      const track = tracks.find((item) => item.id === trackId);
      if (track && !track.waveform?.length && !track.waveformBands?.length) {
        track.waveformError = "";
        drawRowWaveforms(track.id);
        void ensureTrackWaveform(track);
      }
      const ratio = waveformSeekRatio(event.clientX, waveform.getBoundingClientRect());
      selectTrack(trackId);
      seekToRatio(ratio);
      return;
    }
    const row = event.target.closest("[data-track]");
    if (row) selectTrack(row.dataset.track);
  });
  elements.trackRows.addEventListener("contextmenu", (event) => {
    const row = event.target.closest("tr[data-track]");
    if (!row) return;
    event.preventDefault();
    openTrackContextMenu(row.dataset.track, event.clientX, event.clientY);
  });
  elements.trackRows.addEventListener("keydown", (event) => {
    const waveform = event.target.closest("canvas[data-waveform-track]");
    if (waveform && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const current = Number(waveform.getAttribute("aria-valuenow")) / 1000 || 0;
      const next = event.key === "Home" ? 0 : event.key === "End" ? 1 : current + (event.key === "ArrowRight" ? .02 : -.02);
      const trackId = waveform.dataset.waveformTrack;
      selectTrack(trackId);
      seekToRatio(next);
      return;
    }
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const row = event.target.closest("tr[data-track]");
    if (!row) return;
    event.preventDefault();
    const bounds = row.getBoundingClientRect();
    openTrackContextMenu(row.dataset.track, bounds.left + 24, bounds.bottom);
  });
  elements.trackContextMenu.addEventListener("click", (event) => {
    const action = event.target.closest("[data-track-action]");
    if (!action || action.disabled) return;
    const id = elements.trackContextMenu.dataset.trackId;
    const track = tracks.find((item) => item.id === id);
    closeTrackContextMenu();
    if (action.dataset.trackAction === "copy-display-name" && track) void copyTrackValue(trackDisplayName(track), "Название и артист");
    else if (action.dataset.trackAction === "copy-file-name" && track) void copyTrackValue(track.fileName, "Имя файла");
    else if (action.dataset.trackAction === "web-search" && track) void searchTrackOnGoogle(track);
    else if (action.dataset.trackAction === "explorer-search" && track) void findTrackInExplorer(track);
    else if (action.dataset.trackAction === "spectrum" && track) spectrumView.open(track);
    else if (action.dataset.trackAction === "scan-quality" && track) void runQualityScan([track]);
    else if (action.dataset.trackAction === "edit") openTrackDialog(id);
    else if (action.dataset.trackAction === "reset-learning") void resetTrackGenreLearning(id);
    else if (action.dataset.trackAction === "hide") void hideTrackFromList(id);
    else if (action.dataset.trackAction === "restore") void restoreTrackToList(id);
    else if (action.dataset.trackAction === "delete") void deleteTrack(id);
  });
  document.addEventListener("click", (event) => {
    if (!elements.trackContextMenu.hidden && !elements.trackContextMenu.contains(event.target) && !event.target.closest("[data-track-menu]")) closeTrackContextMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeTrackContextMenu();
    if (event.key !== "Delete" || !selectedForSet.size || document.querySelector("dialog[open]")) return;
    if (event.target.matches("input:not([type=checkbox]), textarea, select, [contenteditable=true]")) return;
    event.preventDefault();
    void deleteSelectedTracks();
  });
  window.addEventListener("scroll", closeTrackContextMenu, true);
  window.addEventListener("resize", closeTrackContextMenu);
  document.addEventListener("click", handleLibraryClick);
  const toggleAllVisible = () => {
    const visible = visibleTracks();
    const allSelected = visible.length > 0 && visible.every((track) => selectedForSet.has(track.id));
    if (allSelected) visible.forEach((track) => selectedForSet.delete(track.id));
    else visible.forEach((track) => selectedForSet.add(track.id));
    renderRows();
  };
  byId("check-all-tracks").addEventListener("change", toggleAllVisible);
  elements.deleteSelectedTracks.addEventListener("click", deleteSelectedTracks);
  elements.clearTrackDatabase.addEventListener("click", clearTrackDatabase);
  byId("create-set-selection").addEventListener("click", openPlaylistDialog);
  byId("open-playlist").addEventListener("click", openPlaylistDialog);
  byId("new-playlist").addEventListener("click", openPlaylistDialog);
  byId("build-playlist").addEventListener("click", buildPlaylist);
  document.querySelectorAll('input[name="set-mode"]').forEach((input) => input.addEventListener("change", syncSetMode));
  initPlaylistReorder();
  byId("set-source").addEventListener("change", () => void refreshSetPool());
  elements.playlistDialog.addEventListener("change", (event) => {
    const select = event.target.closest("[data-genre-select]");
    if (!select) return;
    select.closest(".genre-picker").querySelector(".genre-picker-menu").hidden = true;
    const primary = elements.playlistDialog.querySelector('[data-genre-select="primary"]').value;
    const secondary = elements.playlistDialog.querySelector('[data-genre-select="secondary"]').value;
    renderGenrePicker("primary", primary, "Любой жанр", elements.playlistDialog, "set", true);
    renderGenrePicker("secondary", secondary, "Без смены жанра", elements.playlistDialog, "set", true);
  });
  // A drag that starts inside a dialog and ends on the dark backdrop must not count as a click on the backdrop.
  let pointerDownTarget = null;
  document.addEventListener("pointerdown", (event) => { pointerDownTarget = event.target; }, true);
  document.addEventListener("click", (event) => {
    if (event.target instanceof HTMLDialogElement && pointerDownTarget !== event.target) event.stopPropagation();
  }, true);
  byId("save-playlist").addEventListener("click", savePlaylist);
  elements.playlistDialog.addEventListener("click", (event) => {
    if (event.target === elements.playlistDialog) elements.playlistDialog.close();
  });
  elements.genreChoice.addEventListener("change", () => {
    const track = selectedTrack();
    if (track) setTrackGenre(track, elements.genreChoice.value, elements.genreSecondaryChoice.value);
  });
  elements.genreSecondaryChoice.addEventListener("change", () => {
    const track = selectedTrack();
    if (track) setTrackGenre(track, elements.genreChoice.value, elements.genreSecondaryChoice.value);
  });
  byId("save-metadata").addEventListener("click", saveMetadata);
  // Dragging the mouse over text and letting go outside the window must not count as a click on the backdrop
  let pressTarget = null;
  document.addEventListener("pointerdown", (event) => { pressTarget = event.target; }, true);
  document.addEventListener("click", (event) => {
    if (event.target instanceof HTMLDialogElement && pressTarget !== event.target) event.stopPropagation();
  }, true);
  // The window just closes: the track keeps playing and stays selected
  byId("close-details").addEventListener("click", () => byId("track-dialog").close());
  byId("track-dialog").addEventListener("click", (event) => {
    if (event.target === byId("track-dialog")) byId("track-dialog").close();
  });
  byId("scan-duplicates").addEventListener("click", showDuplicateGroups);
  byId("delete-selected-track").addEventListener("click", () => {
    if (selectedId) deleteTrack(selectedId);
  });
  elements.duplicateList.addEventListener("change", updateDuplicateSelection);
  elements.removeDuplicates.addEventListener("click", removeSelectedDuplicates);
  elements.selectDuplicates.addEventListener("click", () => {
    elements.duplicateList.querySelectorAll("[data-remove-duplicate]:not(:disabled)").forEach((input) => { input.checked = true; });
    updateDuplicateSelection();
  });
  byId("close-duplicates").addEventListener("click", () => elements.duplicateDialog.close());
  elements.duplicateDialog.addEventListener("click", (event) => {
    if (event.target === elements.duplicateDialog) elements.duplicateDialog.close();
  });
  byId("reset-view").addEventListener("click", resetFilters);
  const setShelfOpen = (open) => {
    elements.shelf.classList.toggle("is-open", open);
    elements.mobileMenu.setAttribute("aria-expanded", String(open));
  };
  const narrowWindow = window.matchMedia("(max-width: 740px)");
  const workspace = document.querySelector(".workspace");
  const SHELF_KEY = "oa-shelf-collapsed";
  const setShelfCollapsed = (collapsed) => {
    workspace.classList.toggle("shelf-collapsed", collapsed);
    elements.mobileMenu.setAttribute("aria-expanded", String(!collapsed));
    try { localStorage.setItem(SHELF_KEY, collapsed ? "1" : "0"); } catch { /* private window */ }
  };
  try { if (localStorage.getItem(SHELF_KEY) === "1") workspace.classList.add("shelf-collapsed"); } catch { /* storage blocked */ }
  if (!narrowWindow.matches) elements.mobileMenu.setAttribute("aria-expanded", String(!workspace.classList.contains("shelf-collapsed")));
  // wide window: the button hides / shows the left panel; narrow window: it opens the panel as a drawer
  elements.mobileMenu.addEventListener("click", () => {
    if (document.body.classList.contains("tracks-only")) setShelfCollapsed(false);
    else if (narrowWindow.matches) setShelfOpen(!elements.shelf.classList.contains("is-open"));
    else setShelfCollapsed(!workspace.classList.contains("shelf-collapsed"));
  });
  updateSetLayout = initLibraryLayout(() => { renderTrackColumnWidths(); renderPlayerDock(); });
  renderSetContents();
  // on a narrow window the library panel is a drawer: a click anywhere else, a choice inside it or Esc closes it again
  document.addEventListener("click", (event) => {
    if (!elements.shelf.classList.contains("is-open") || elements.mobileMenu.contains(event.target)) return;
    if (!elements.shelf.contains(event.target) || event.target.closest("[data-filter], [data-playlist], [data-genre]")) setShelfOpen(false);
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && elements.shelf.classList.contains("is-open")) setShelfOpen(false); });
  elements.playTrack.addEventListener("click", () => {
    const track = selectedTrack();
    if (track) playTrackById(track.id);
  });
  elements.dockPlay.addEventListener("click", () => {
    const track = selectedTrack();
    if (track) playTrackById(track.id);
  });
  elements.restartTrack.addEventListener("click", restartSelectedTrack);
  elements.stopTrack.addEventListener("click", stopSelectedTrack);
  elements.dockRestart.addEventListener("click", restartSelectedTrack);
  elements.dockStop.addEventListener("click", stopSelectedTrack);
  elements.masterVolume.addEventListener("input", () => setMasterVolume(elements.masterVolume.value));
  elements.globalVolume.addEventListener("input", () => setMasterVolume(elements.globalVolume.value));
  player.addEventListener("play", setTrackPlayingState);
  player.addEventListener("pause", setTrackPlayingState);
  player.addEventListener("timeupdate", updatePlayerProgress);
  player.addEventListener("loadedmetadata", syncPlayerMetadata);
  player.addEventListener("durationchange", syncPlayerMetadata);
  player.addEventListener("seeking", updatePlayerProgress);
  player.addEventListener("seeked", updatePlayerProgress);
  player.addEventListener("ended", () => {
    setTrackPlayingState();
    updatePlayerProgress();
  });
  player.addEventListener("error", () => {
    const track = tracks.find((item) => item.id === currentAudioId);
    if (!track || !hasTrackMedia(track.id) || !player.error || player.currentSrc !== audioUrls.get(track.id)) return;
    if (aiffPlaybackPrepared.has(track.id)) {
      toast("Не удалось воспроизвести локально декодированную копию этого файла.", "warning");
      return;
    }
    const resume = !player.paused;
    void prepareLocalPlayback(track).then(() => {
      if (currentAudioId !== track.id) return;
      ensurePlayerTrackLoaded(track);
      if (resume) void player.play().catch(() => toast("Не удалось запустить декодированный трек.", "warning"));
    }).catch((error) => toast("Не удалось открыть файл: " + error.message, "warning"));
  });
  initWaveStyleSwitch();
  onLanguageChange(() => renderWorkflow()); // texts built from live state are rebuilt in the new language
  elements.waveformSeek.addEventListener("input", seekFromSlider);
  elements.playerLine.addEventListener("input", seekFromSlider);
  elements.dockLine.addEventListener("input", seekFromSlider);
  initDockWaveInput();
  initQuantize();
  window.addEventListener("resize", () => {
    drawWaveform(selectedTrack());
    drawDockWaveform(selectedTrack());
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      if (document.body.classList.contains("hide-overview")) {
        document.querySelector('#layout-controls [data-panel="genre-overview"]')?.click();
      }
      elements.search.focus();
    }
    // Space plays / pauses the selected track, like in a DJ program. Not while typing, not on a focused button or checkbox
    // (Space presses that control itself), not inside an open window, and a held key does not toggle again and again.
    if (event.code === "Space" && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey
      && !event.target.closest?.("input, textarea, select, button, [contenteditable=true], [role=slider], dialog[open]")
      && !elements.dockPlay.disabled) {
      event.preventDefault();  // also stops the page from scrolling down
      elements.dockPlay.click();
    }
  });
}

// Manual labels originate in the chooser. Only the transfer action reads the local prediction.
function genreMappingGuide() {
  const overlay = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  overlay.id = "genre-mapping-guide";
  overlay.setAttribute("aria-hidden", "true");
  overlay.setAttribute("preserveAspectRatio", "none");
  document.body.append(overlay);
  const scroll = elements.trackScroll;
  let active = null;
  function draw() {
    overlay.replaceChildren();
    if (!active) return;
    const box = scroll.getBoundingClientRect();
    const bounds = scroll.querySelector("table").getBoundingClientRect();
    const top = Math.max(0, box.top);
    const bottom = Math.min(innerHeight, bounds.bottom, box.top + scroll.clientHeight);
    if (bottom <= top || !bounds.width) return;
    function column(key) {
      const th = scroll.querySelector('th[data-column="' + key + '"]');
      if (!th?.offsetWidth) return null;
      const rect = th.getBoundingClientRect();
      const left = Math.max(box.left, rect.left), right = Math.min(box.right, rect.right);
      if (right - left < 8) return null;
      return { left, right, top, bottom, center: (left + right) / 2, header: rect.height };
    }
    const local = active === elements.useSelectedLocalGenres;
    const dest = column("genre");
    const source = local ? column("localGenre") : active.getBoundingClientRect();
    if (!dest || !source) return;
    overlay.setAttribute("viewBox", "0 0 " + innerWidth + " " + innerHeight);
    const frame = (r, color) => '<rect x="' + (r.left + 1.5) + '" y="' + (r.top + 1.5) + '" width="' + (r.right-r.left-3) +
      '" height="' + (r.bottom-r.top-3) + '" rx="6" fill="' + color + '" fill-opacity=".085" stroke="' + color + '" stroke-width="2"/>';
    let path;
    if (local) {
      const y = top + Math.min(dest.header + 5, (bottom-top) * 0.55);
      path = "M" + source.center + " " + y + " L" + dest.center + " " + y;
    } else {
      const x = (source.left + source.right) / 2;
      const y = source.top - 2;
      const end = bottom - Math.min(18, (bottom-top)/3);
      const bend = (y + end) / 2;
      path = "M" + x + " " + y + " C" + x + " " + bend + " " + dest.center + " " + bend + " " + dest.center + " " + end;
    }
    overlay.innerHTML = '<defs><marker id="mapping-tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 L2 5Z" fill="#50f6a8"/></marker></defs>'
      + frame(source, "#ff6276") + frame(dest, "#50f6a8")
      + '<path d="' + path + '" fill="none" stroke="#081326" stroke-width="6" stroke-linecap="round"/>'
      + '<path d="' + path + '" fill="none" stroke="#50f6a8" stroke-width="3" marker-end="url(#mapping-tip)"/>';
  }
  window.addEventListener("resize", draw);
  window.addEventListener("scroll", () => { if (active) draw(); }, true);
  new ResizeObserver(draw).observe(scroll);
  return control => {
    const button = control?.querySelector("button");
    active = button === elements.editSelectedGenres || button === elements.useSelectedLocalGenres ? button : null;
    draw();
  };
}

function wireActionTooltips() {
  const showMapping = genreMappingGuide();
  const tooltip = byId("action-tooltip");
  const controls = document.querySelectorAll(".table-action-control[data-tooltip]");
  let activeControl = null;
  let showTimer = 0;

  const hideTooltip = () => {
    window.clearTimeout(showTimer);
    showTimer = 0;
    activeControl = null;
    showMapping(null);
    tooltip.hidden = true;
  };

  const positionTooltip = () => {
    if (!activeControl || tooltip.hidden) return;
    const controlRect = activeControl.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    const horizontalPadding = 10;
    const left = Math.max(horizontalPadding, Math.min(
      controlRect.left + (controlRect.width - tooltipRect.width) / 2,
      window.innerWidth - tooltipRect.width - horizontalPadding
    ));
    const above = controlRect.top - tooltipRect.height - 8;
    const below = controlRect.bottom + 8;
    const top = activeControl.contains(elements.editSelectedGenres) && below + tooltipRect.height < window.innerHeight ? below : above >= horizontalPadding
      ? above
      : Math.min(controlRect.bottom + 8, window.innerHeight - tooltipRect.height - horizontalPadding);
    tooltip.style.left = left + "px";
    tooltip.style.top = Math.max(horizontalPadding, top) + "px";
  };

  const scheduleTooltip = (control) => {
    window.clearTimeout(showTimer);
    activeControl = control;
    showMapping(control);
    showTimer = window.setTimeout(() => {
      if (activeControl !== control) return;
      tooltip.textContent = control.dataset.tooltip;
      tooltip.hidden = false;
      positionTooltip();
    }, 1000);
  };

  const dismissIfOutside = (control) => {
    if (control.matches(":hover") || control.contains(document.activeElement)) return;
    if (activeControl === control) hideTooltip();
  };

  for (const control of controls) {
    control.addEventListener("pointerenter", () => scheduleTooltip(control));
    control.addEventListener("click", hideTooltip);
    control.addEventListener("pointerleave", () => dismissIfOutside(control));
    control.addEventListener("focusin", () => scheduleTooltip(control));
    control.addEventListener("focusout", (event) => {
      if (!control.contains(event.relatedTarget)) dismissIfOutside(control);
    });
  }

  window.addEventListener("resize", positionTooltip);
  window.addEventListener("scroll", positionTooltip, true);
}

wireEvents();
startTelemetryPolling();
initialize();
