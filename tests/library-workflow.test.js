import test from "node:test";
import assert from "node:assert/strict";
import { getTrackAnalysisState, isAnalysisTaskDone, pendingAnalysisTasks, recoverInterruptedAnalysis } from "../src/analysis-workflow.js";
import { discoverGenreFolders, ensureDirectoryAtPath, findGenreFolder, getGenreFolderSegments, normalizeGenreFolder, resolveGenreExportPath } from "../src/library-folders.js";

function file(name) {
  return { kind: "file", name };
}

function directory(name, children = []) {
  return {
    kind: "directory",
    name,
    async *values() {
      yield* children;
    }
  };
}

test("selective task queue only schedules unfinished checks", () => {
  const track = { analysisTasks: { bpm: "done", key: "error", genre: "pending" } };
  assert.deepEqual(pendingAnalysisTasks(track, ["bpm", "key", "genre", "energy"]), ["key", "genre", "energy"]);
  assert.equal(isAnalysisTaskDone(track, "bpm"), true);
  assert.equal(isAnalysisTaskDone(track, "genre"), false);
  assert.deepEqual(pendingAnalysisTasks({ analysisTasks: { bpm: "done" }, dspAnalyzedAt: 1 }, ["key", "energy"]), ["key", "energy"]);
});

test("track state distinguishes unscanned, partial, review, and complete", () => {
  assert.equal(getTrackAnalysisState({ analysisTasks: {} }), "unscanned");
  assert.equal(getTrackAnalysisState({ analysisTasks: { bpm: "done" } }), "partial");
  assert.equal(getTrackAnalysisState({ analysisTasks: { bpm: "done", genre: "done" }, genreResult: { confidence: "low" } }), "review");
  assert.equal(getTrackAnalysisState({ genre: "House", analysisTasks: { bpm: "done", key: "done", energy: "done", genre: "done" } }), "ready");
});

test("interrupted scans recover from the persisted analyzing state", () => {
  const interrupted = { analysisStatus: "analyzing", currentTask: "Жанр", analysisTasks: { bpm: "done", key: "pending" } };
  const recovered = recoverInterruptedAnalysis(interrupted);
  assert.equal(recovered.analysisStatus, "partial");
  assert.equal(recovered.currentTask, "");
  assert.equal(interrupted.analysisStatus, "analyzing");
  assert.equal(recoverInterruptedAnalysis({ analysisStatus: "analyzing", genre: "House", analysisTasks: { bpm: "done", key: "done", energy: "done", genre: "done" } }).analysisStatus, "ready");
  // a track the local stage left waiting for the sources, with only a local-model guess: it goes to Needs a listen
  assert.equal(recoverInterruptedAnalysis({ analysisStatus: "analyzing", genre: "", genreOrigin: "model", localGenre: "Kuduro", genreVerified: false,
    analysisTasks: { bpm: "done", key: "done", energy: "done", genre: "done" } }).analysisStatus, "review");
});

test("genre shelf only lists folders that exist in the selected library", async () => {
  const root = directory("DJ Library", [
    directory("House", [directory("Deep House", [file("one.mp3"), file("cover.jpg")]), directory("Afro House", [directory("Afro Tech", [file("afro.flac")])])]),
    directory("Breakbeat", [file("break.flac")]),
    directory("Trance"),
    directory("Playlists", [file("set.m3u8")]),
    directory("Needs review", [file("untagged.mp3")])
  ]);
  const folders = await discoverGenreFolders(root);
  assert.deepEqual(folders, [
    { name: "Breakbeat", path: "Breakbeat", fileCount: 1 },
    { name: "House", path: "House", fileCount: 0 },
    { name: "Afro House", path: "House/Afro House", fileCount: 0 },
    { name: "Afro Tech", path: "House/Afro House/Afro Tech", fileCount: 1 },
    { name: "Deep House", path: "House/Deep House", fileCount: 1 },
    { name: "Trance", path: "Trance", fileCount: 0 }
  ]);
  assert.equal(findGenreFolder(folders, "deep-house")?.path, "House/Deep House");
  assert.equal(normalizeGenreFolder("  Deep_House "), "deep house");
  assert.equal(findGenreFolder(folders, "Techno"), null);
});

test("genre shelf discovers the empty genre folders in a DJ library", async () => {
  const genreNames = [
    "Afro House", "Deep House", "House", "Indie Dance", "Melodic House",
    "Melodic Techno", "Minimal Techno", "Organic House", "Progressive House", "Tech House"
  ];
  const folders = await discoverGenreFolders(directory("EXPORT DJ", genreNames.map((name) => directory(name))));
  assert.deepEqual(folders.map((folder) => folder.name).sort(), genreNames.sort());
  assert.ok(folders.every((folder) => folder.fileCount === 0));
});

test("genre export paths support a main style with a secondary influence", () => {
  assert.deepEqual(getGenreFolderSegments("Tech House", "Indie Dance"), ["Tech House - Indie Dance"]);
  assert.deepEqual(getGenreFolderSegments("House", "Afro House"), ["House - Afro House"]);
  assert.deepEqual(getGenreFolderSegments("Afro House", "House"), ["Afro House - House"]);
  assert.deepEqual(getGenreFolderSegments("Afro House", "Afro Tech"), ["Afro House - Afro Tech"]);
  assert.deepEqual(getGenreFolderSegments("Melodic House"), ["Melodic House"]);
  assert.deepEqual(getGenreFolderSegments("Tech House", "Tech House"), ["Tech House"]);
  assert.deepEqual(getGenreFolderSegments("Afro Tech"), ["Afro Tech"]);
  assert.deepEqual(getGenreFolderSegments("Indie Tech"), ["Indie Tech"]);
  assert.deepEqual(getGenreFolderSegments("Custom genre"), ["Custom genre"]);
  assert.deepEqual(getGenreFolderSegments("Other"), ["Needs review"]);
  assert.deepEqual(getGenreFolderSegments(""), ["Needs review"]);
});

test("export reuses root genre folders and does not nest into existing taxonomy folders", () => {
  const folders = [
    { name: "Afro Tech", path: "House/Afro House/Afro Tech", fileCount: 3 },
    { name: "Afro Tech", path: "Afro Tech", fileCount: 8 }
  ];
  assert.equal(resolveGenreExportPath(folders, "Afro Tech"), "Afro Tech");
  assert.equal(resolveGenreExportPath([{ name: "Afro Tech", path: "House/Afro House/Afro Tech", fileCount: 8 }], "Afro Tech"), "Afro Tech");
  assert.equal(resolveGenreExportPath([{ name: "Tech House", path: "Tech House", fileCount: 3 }], "Tech House"), "Tech House");
});

test("export places subgenre folders beside main genres", () => {
  const folders = [
    { name: "Afro House", path: "Afro House", fileCount: 0 },
    { name: "Afro House", path: "House/Afro House", fileCount: 0 },
    { name: "House", path: "House", fileCount: 0 },
    { name: "Indie Dance", path: "Indie Dance", fileCount: 0 },
    { name: "Tech House", path: "Tech House", fileCount: 0 }
  ];
  assert.equal(resolveGenreExportPath(folders, "Afro Tech"), "Afro Tech");
  assert.equal(resolveGenreExportPath(folders, "Indie Tech"), "Indie Tech");
  assert.equal(resolveGenreExportPath(folders, "Afro House"), "Afro House");
  assert.equal(resolveGenreExportPath(folders, "Tech House", "Indie Dance"), "Tech House - Indie Dance");
  assert.equal(resolveGenreExportPath([{ name: "Indie Dance", path: "Tech House/Indie Dance", fileCount: 0 }], "Tech House", "Indie Dance"), "Tech House - Indie Dance");
});

test("export creates one flat folder named after both genres", async () => {
  const created = [];
  const root = {
    folders: new Map(),
    async getDirectoryHandle(name, options) {
      let folder = this.folders.get(name);
      if (!folder && options?.create) {
        created.push(name);
        folder = { name, folders: new Map(), async getDirectoryHandle(child, childOptions) {
          let nested = this.folders.get(child);
          if (!nested && childOptions?.create) {
            created.push(child);
            nested = { name: child, folders: new Map() };
            this.folders.set(child, nested);
          }
          return nested;
        } };
        this.folders.set(name, folder);
      }
      return folder;
    }
  };

  const path = resolveGenreExportPath([], "Tech House", "Indie Dance");
  const target = await ensureDirectoryAtPath(root, path);
  assert.equal(target.name, "Tech House - Indie Dance");
  assert.deepEqual(created, ["Tech House - Indie Dance"]);
});

test("library index finds an exported track by file name in any genre folder", async () => {
  const { indexLibraryAudio } = await import("../src/library-folders.js");
  const file = (name) => ({ kind: "file", name });
  const folder = (name, entries) => ({ kind: "directory", name, async *values() { yield* entries; } });
  const root = folder("Library", [
    folder("Tech House", [file("Artist - Song.mp3"), file("notes.txt")]),
    folder("Indie Dance", [folder("Old", [file("ARTIST - SONG.mp3")]), file("Other.wav")])
  ]);
  const index = await indexLibraryAudio(root);
  assert.deepEqual(index.get("artist - song.mp3").map((item) => item.folder).sort(), ["Indie Dance/Old", "Tech House"]);
  assert.equal(index.has("notes.txt"), false);
  assert.equal(index.get("other.wav")[0].folder, "Indie Dance");
});

test("a genre search that ends without a sure genre sends the track to Needs a listen", () => {
  const scanned = { analysisTasks: { bpm: "done", key: "done", energy: "done" }, hybridStatus: "done", hybridGenreChecked: true };
  assert.equal(getTrackAnalysisState({ ...scanned, hybridResult: { final_genre: null } }), "review");
  const weak = { ...scanned, genre: "Afro House", analysisTasks: { ...scanned.analysisTasks, genre: "done" } };
  assert.equal(getTrackAnalysisState({ ...weak, hybridResult: { final_genre: "Afro House", genre_confidence: "low" } }), "review");
  assert.equal(getTrackAnalysisState({ ...weak, hybridResult: { final_genre: "Afro House", genre_confidence: "medium" } }), "ready");
  assert.equal(getTrackAnalysisState({ ...weak, genreVerified: true, hybridResult: { final_genre: "Afro House", genre_confidence: "low" } }), "ready");
});

test("a finished analysis that leaves the final genre empty sends the track to Needs a listen", () => {
  const done = { analysisTasks: { bpm: "done", key: "done", genre: "done", energy: "done" }, dspAnalyzedAt: 1 };
  assert.equal(getTrackAnalysisState({ ...done, genre: "" }), "review");
  assert.equal(getTrackAnalysisState({ ...done, genre: "Afro House" }), "ready");
  assert.equal(getTrackAnalysisState({ ...done, genre: "", analysisTasks: { ...done.analysisTasks, genre: "pending" } }), "partial");
});

test("a sure online genre is not sent to Needs a listen by the audio model's doubt, a model guess alone is never finished", () => {
  const done = { analysisTasks: { bpm: "done", key: "done", genre: "done", energy: "done" }, hybridStatus: "done", hybridGenreChecked: true };
  const online = { ...done, genre: "Afro House", genreOrigin: "hybrid", genreResult: { confidence: "low" } };
  assert.equal(getTrackAnalysisState({ ...online, hybridResult: { final_genre: "Afro House", genre_confidence: "medium" } }), "ready");
  assert.equal(getTrackAnalysisState({ ...online, hybridResult: { final_genre: "Afro House", genre_confidence: "low" } }), "review");
  const guess = { analysisTasks: done.analysisTasks, genre: "Tech House", genreOrigin: "model", genreResult: { confidence: "medium" } };
  assert.equal(getTrackAnalysisState(guess), "review");
  assert.equal(getTrackAnalysisState({ ...guess, genreVerified: true }), "ready");
});
