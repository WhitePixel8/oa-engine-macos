import test from "node:test";
import assert from "node:assert/strict";
import { findDuplicateGroups } from "../src/duplicate-detection.js";

test("finds repeated title and artist even when encoded files have different sizes", () => {
  const groups = findDuplicateGroups([
    { id: "one", artist: "Ape Drums", title: "Like Dat", fileName: "Like Dat.mp3", fileSize: 12000000 },
    { id: "two", artist: "Ape Drums", title: "Like Dat", fileName: "Like Dat (1).flac", fileSize: 58000000 },
    { id: "three", artist: "Other Artist", title: "Like Dat", fileName: "Like Dat.wav", fileSize: 12000000 }
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].tracks.map((track) => track.id), ["two", "one"]); // the FLAC (lossless) comes first and stays; the MP3 is the copy to remove
  assert.ok(groups[0].reasons.includes("Название и артист совпадают"));
});

test("uses exact file size with a close normalized name as a second signal", () => {
  const groups = findDuplicateGroups([
    { id: "one", title: "Night Drive Original Mix", fileName: "Night Drive Original Mix.mp3", fileSize: 9000000 },
    { id: "two", title: "Night Drive Original Mix Edit", fileName: "Night Drive Original Mix Edit.wav", fileSize: 9000000 },
    { id: "three", title: "Quiet Morning", fileName: "Quiet Morning.mp3", fileSize: 9000000 }
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].tracks.map((track) => track.id), ["two", "one"]); // same size: the WAV (lossless) is the better one
  assert.ok(groups[0].reasons.includes("Размер файла совпадает, названия похожи"));
});

test("inside a group the best copy comes first: WAV before MP3, then the bigger file", () => {
  const groups = findDuplicateGroups([
    { id: "a", fileName: "Artist - Song.mp3", artist: "Artist", title: "Song", fileSize: 9_000_000 },
    { id: "b", fileName: "Artist - Song.wav", artist: "Artist", title: "Song", fileSize: 50_000_000 },
    { id: "c", fileName: "Artist - Song (1).mp3", artist: "Artist", title: "Song", fileSize: 6_000_000 }
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].tracks.map((track) => track.id), ["b", "a", "c"]);
});

test("a WAV stays even when it is smaller than the MP3 copy", () => {
  const [group] = findDuplicateGroups([
    { id: "m", fileName: "Artist - Song.mp3", artist: "Artist", title: "Song", fileSize: 12_000_000 },
    { id: "w", fileName: "Artist - Song.wav", artist: "Artist", title: "Song", fileSize: 5_000_000 }
  ]);
  assert.equal(group.tracks[0].id, "w");
});
