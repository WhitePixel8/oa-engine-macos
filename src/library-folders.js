import { GENRE_BY_NAME, canonicalGenreName } from "./genre-taxonomy.js";
import { isSupportedAudioFilename } from "./audio-formats.js";

const IGNORED_FOLDERS = new Set(["playlists", "needs review", "unsorted"]);
const NORMALIZED_GENRES = new Set(Array.from(GENRE_BY_NAME.keys(), normalizeGenreFolder));

export function normalizeGenreFolder(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase().replace(/[\s_-]+/g, " ").trim();
}

export function getGenreFolderSegments(genre, secondary = "") {
  if (!genre) return ["Needs review"];
  // Folders are always named with the app's own genre spelling, whatever source the genre came from
  const primaryName = canonicalGenreName(genre);
  const secondaryName = canonicalGenreName(secondary);
  const primaryKey = normalizeGenreFolder(primaryName);
  const secondaryKey = normalizeGenreFolder(secondaryName);
  // Both genres are written into the folder name: "House" + "Afro House" -> "House - Afro House" (a separate folder from plain "Afro House"),
  // "Tech House" + "Deep House" -> "Tech House - Deep House". Only the very same genre twice is written once.
  const destinationName = !secondaryName || secondaryKey === primaryKey ? primaryName : primaryName + " - " + secondaryName;
  const folderName = destinationName.replace(/[\\/]+/g, " - ").trim();
  return !folderName || normalizeGenreFolder(folderName) === "other" ? ["Needs review"] : [folderName];
}

export async function ensureDirectoryAtPath(root, path) {
  let directory = root;
  for (const segment of String(path ?? "").split("/").filter(Boolean)) {
    directory = await directory.getDirectoryHandle(segment, { create: true });
  }
  return directory;
}

export function findGenreFolder(folders, genre) {
  const normalized = normalizeGenreFolder(genre);
  return folders
    .filter((folder) => normalizeGenreFolder(folder.name) === normalized)
    .sort((first, second) => first.path.split("/").length - second.path.split("/").length || first.path.localeCompare(second.path))[0] ?? null;
}

export function resolveGenreExportPath(folders, genre, secondary = "") {
  const proposedPath = getGenreFolderSegments(genre, secondary)[0];
  const normalizedPath = normalizeGenreFolder(proposedPath);
  const existingRootFolder = folders.find((folder) => (
    String(folder.path ?? folder.name).split(/[\\/]/).length === 1
      && normalizeGenreFolder(folder.name) === normalizedPath
  ));
  return existingRootFolder?.path ?? proposedPath;
}

// Every audio file already in the library, by lower-cased file name, wherever it sits: name -> [{ folder, name, handle }].
export async function indexLibraryAudio(root, prefix = "", index = new Map()) {
  for await (const entry of root.values()) {
    if (entry.kind === "directory") await indexLibraryAudio(entry, `${prefix}${entry.name}/`, index);
    else if (entry.kind === "file" && isSupportedAudioFilename(entry.name)) {
      const key = entry.name.toLocaleLowerCase();
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ folder: prefix.replace(/\/$/, ""), name: entry.name, handle: entry });
    }
  }
  return index;
}

export async function discoverGenreFolders(root, prefix = "") {
  const folders = [];
  for await (const entry of root.values()) {
    if (entry.kind !== "directory" || IGNORED_FOLDERS.has(normalizeGenreFolder(entry.name))) continue;
    let directAudioCount = 0;
    let childDirectoryCount = 0;
    const childFolders = [];
    for await (const child of entry.values()) {
      if (child.kind === "directory") childDirectoryCount += 1;
      else if (child.kind === "file" && isSupportedAudioFilename(child.name)) directAudioCount += 1;
    }
    if (childDirectoryCount) childFolders.push(...await discoverGenreFolders(entry, `${prefix}${entry.name}/`));
    const isKnownGenre = NORMALIZED_GENRES.has(normalizeGenreFolder(entry.name));
    if (directAudioCount || isKnownGenre) {
      folders.push({ name: entry.name, path: `${prefix}${entry.name}`, fileCount: directAudioCount });
    }
    folders.push(...childFolders);
  }
  return folders.sort((first, second) => first.path.localeCompare(second.path));
}

// The same list discoverGenreFolders builds from a folder handle, made from the saved index of the DJ database:
// directories = [{ path, name, fileCount }] (fileCount = audio files directly inside).
export function foldersFromIndex(directories) {
  const folders = [];
  for (const directory of directories ?? []) {
    const segments = String(directory.path).split("/");
    if (segments.some((segment) => IGNORED_FOLDERS.has(normalizeGenreFolder(segment)))) continue;
    const fileCount = Number(directory.fileCount) || 0;
    if (fileCount || NORMALIZED_GENRES.has(normalizeGenreFolder(directory.name))) folders.push({ name: directory.name, path: directory.path, fileCount });
  }
  return folders.sort((first, second) => first.path.localeCompare(second.path));
}
