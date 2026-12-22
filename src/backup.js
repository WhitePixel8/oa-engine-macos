const BACKUP_FORMAT = "the-roll-library-backup";
const BACKUP_VERSION = 1;
const OMITTED_FIELDS = new Set([
  "file", "sourceRootHandle", "sourcePath", "waveform", "waveformBands", "analysisProgress", "currentTask",
  "activeTaskIndex", "activeTaskCount", "analysisPerformance"
]);
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/i;

function makePortable(value, key = "") {
  if (OMITTED_FIELDS.has(key) || typeof value === "function") return undefined;
  if (typeof Blob !== "undefined" && value instanceof Blob) return undefined;
  if (Array.isArray(value)) return value.map((item) => makePortable(item)).filter((item) => item !== undefined);
  if (!value || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  return Object.fromEntries(Object.entries(value)
    .map(([entryKey, entryValue]) => [entryKey, makePortable(entryValue, entryKey)])
    .filter(([, entryValue]) => entryValue !== undefined));
}

function validateTrack(track, index) {
  if (!track || typeof track !== "object" || Array.isArray(track)
    || typeof track.id !== "string" || !track.id.trim() || track.id.length > 240
    || typeof track.fileName !== "string" || !track.fileName.trim() || track.fileName.length > 1024) {
    throw new TypeError("В резервной копии повреждена запись трека №" + (index + 1) + ".");
  }
  const portable = makePortable(track);
  if (Number.isFinite(portable.fileSize) && portable.fileSize < 0) throw new TypeError("В резервной копии указан неверный размер файла.");
  if (portable.analysisStatus === "analyzing") portable.analysisStatus = "unscanned";
  return portable;
}

function validatePlaylist(playlist, index) {
  if (!playlist || typeof playlist !== "object" || Array.isArray(playlist)
    || typeof playlist.id !== "string" || !playlist.id.trim()
    || typeof playlist.name !== "string" || !playlist.name.trim()
    || !Array.isArray(playlist.trackIds) || playlist.trackIds.some((id) => typeof id !== "string")) {
    throw new TypeError("В резервной копии повреждён сет №" + (index + 1) + ".");
  }
  return { id: playlist.id, name: playlist.name, trackIds: [...new Set(playlist.trackIds)] };
}

function validateGenreExample(example, index) {
  if (!example || typeof example !== "object" || !FINGERPRINT_PATTERN.test(String(example.fingerprint ?? ""))
    || typeof example.primary !== "string" || !example.primary.trim()
    || !["corrected", "accepted", "source"].includes(example.kind)
    || typeof example.secondary !== "string" || example.secondary.length > 80
    || !example.profile || typeof example.profile !== "object" || Array.isArray(example.profile)
    || Object.keys(example.profile).length === 0 || Object.keys(example.profile).length > 1024) { // one score per genre of the analysis taxonomy (129 today)
    throw new TypeError("В резервной копии повреждён пример жанра №" + (index + 1) + ".");
  }
  for (const [genre, score] of Object.entries(example.profile)) {
    if (!genre || genre.length > 80 || !Number.isFinite(Number(score)) || Number(score) < 0 || Number(score) > 1) {
      throw new TypeError("В резервной копии повреждён профиль жанра №" + (index + 1) + ".");
    }
  }
  const portable = makePortable(example);
  if (portable.secondary.trim().toLocaleLowerCase() === portable.primary.trim().toLocaleLowerCase()) portable.secondary = "";
  if (!portable.profile_version) portable.profile_version = "clap-htsat-unfused-taxonomy-v2";
  return portable;
}

export function createLibraryBackup({ tracks = [], playlists = [], genreLearningExamples = [], createdAt = new Date().toISOString() } = {}) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt,
    includesAudioFiles: false,
    tracks: tracks.map((track, index) => validateTrack(track, index)),
    playlists: playlists.map((playlist, index) => validatePlaylist(playlist, index)),
    genreLearningExamples: genreLearningExamples.map((example, index) => validateGenreExample(example, index))
  };
}

export function parseLibraryBackup(value) {
  let document = value;
  if (typeof value === "string") {
    try {
      document = JSON.parse(value);
    } catch {
      throw new TypeError("Файл не является корректным JSON.");
    }
  }
  if (!document || typeof document !== "object" || Array.isArray(document)
    || document.format !== BACKUP_FORMAT || document.version !== BACKUP_VERSION
    || !Array.isArray(document.tracks) || !Array.isArray(document.playlists)
    || !Array.isArray(document.genreLearningExamples)) {
    throw new TypeError("Формат резервной копии O.A. Engine не распознан.");
  }
  if (document.tracks.length > 100_000 || document.playlists.length > 10_000 || document.genreLearningExamples.length > 5_000) {
    throw new RangeError("В резервной копии слишком много записей.");
  }
  const tracks = document.tracks.map(validateTrack);
  if (new Set(tracks.map((track) => track.id)).size !== tracks.length) throw new TypeError("В резервной копии повторяются ID треков.");
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: typeof document.createdAt === "string" ? document.createdAt : "",
    includesAudioFiles: false,
    tracks,
    playlists: document.playlists.map(validatePlaylist),
    genreLearningExamples: document.genreLearningExamples.map(validateGenreExample)
  };
}

export function mergeRecordsById(current, incoming) {
  const records = new Map((current ?? []).filter((item) => item?.id != null).map((item) => [item.id, item]));
  for (const item of incoming ?? []) records.set(item.id, item);
  return Array.from(records.values());
}
