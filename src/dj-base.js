// Client of the DJ database service (see analysis/dj_base.py): the base folder is a setting, its content is an index kept on disk.
async function call(url, body) {
  const response = await fetch(url, body === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    // a missing folder reads like the browser's own folder API, so the export code handles both the same way
    if (response.status === 404) throw new DOMException(payload.error || "Not found", "NotFoundError");
    throw new Error(payload.error || "Локальный сервер ответил HTTP " + response.status + ".");
  }
  return payload;
}

// The DJ database folder as a folder handle (the part of the browser's FileSystemDirectoryHandle the export uses): the export writes
// into it through the local server, so the folder set in the settings works without picking it again in the browser.
export function djBaseFolderHandle(basePath, folder = "") {
  const name = folder ? folder.split("/").pop() : String(basePath).replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const child = (segment) => (folder ? folder + "/" : "") + segment;
  const fileHandle = (fileName, size) => ({
    kind: "file", name: fileName, size, // size: known from the listing, so duplicates are checked without reading the file
    async getFile() {
      const response = await fetch("/api/dj-base/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, name: fileName }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Не удалось прочитать файл «" + fileName + "».");
      return new File([await response.blob()], fileName);
    },
    async createWritable() {
      const parts = [];
      return {
        write: async (data) => { parts.push(data); },
        close: async () => {
          const response = await fetch("/api/dj-base/write?folder=" + encodeURIComponent(folder) + "&name=" + encodeURIComponent(fileName),
            { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Blob(parts) });
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Не удалось записать «" + fileName + "».");
        }
      };
    }
  });
  return {
    kind: "directory", name, basePath, folder, viaServer: true,
    async getDirectoryHandle(segment, { create = false } = {}) {
      if (!create) await call("/api/dj-base/list", { folder: child(segment) }); // NotFoundError when it is not there
      return djBaseFolderHandle(basePath, child(segment)); // a new folder is made by the server with its first file
    },
    async getFileHandle(fileName) {
      return fileHandle(fileName);
    },
    async *values() {
      let entries;
      try {
        entries = (await call("/api/dj-base/list", { folder })).entries;
      } catch (error) {
        if (error.name === "NotFoundError") return;
        throw error;
      }
      for (const entry of entries) yield entry.kind === "directory" ? djBaseFolderHandle(basePath, child(entry.name)) : fileHandle(entry.name, entry.size);
    }
  };
}

export const readDjBaseState = () => call("/api/dj-base");
export const setDjBasePath = (path) => call("/api/dj-base/path", { path });
export const scanDjBase = (force = false) => call("/api/dj-base/index", { force });
export const openDjBaseFile = (path) => call("/api/dj-base/open", { path });
export const exchangeGenreDatabase = (action, data = {}) => call("/api/dj-base/genre-" + action, data);
export const saveBackupToDataFolder = (backup) => call("/api/dj-base/backup", backup);
// folder: move the file into that folder of the base too (empty: it stays in its own folder)
export const renameDjBaseFile = (path, name, folder = "") => call("/api/dj-base/rename", { path, name, folder });
export const writeDjBaseTags =(path, values, remove) => call("/api/dj-base/tags", { path, values, remove });
export const saveDjBaseResult =(path, values) => call("/api/dj-base/result", { path, values });
// xmlPath: a collection Rekordbox exported (updated in place); empty: the program's own XML next to the DJ base
export const exportRekordboxXml = (tracks, xmlPath = "") => call("/api/dj-base/rekordbox", { tracks, xmlPath });

// Values worth remembering about a scanned track: only what was really measured and finished.
export function measuredValues(track) {
  const tasks = track.analysisTasks ?? {};
  const values = { tasks: {} };
  if (tasks.bpm === "done" && Number.isFinite(track.bpm)) { values.bpm = track.bpm; values.tasks.bpm = "done"; }
  if (tasks.key === "done" && (track.camelot || track.key)) {
    values.key = track.key || track.camelot;
    values.camelot = track.camelot || "";
    values.tasks.key = "done";
  }
  if (tasks.energy === "done" && Number.isFinite(track.energy)) { values.energy = track.energy; values.energyLabel = track.energyLabel || ""; values.tasks.energy = "done"; }
  return Object.keys(values.tasks).length ? values : null;
}
