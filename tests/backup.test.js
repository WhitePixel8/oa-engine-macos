import test from "node:test";
import assert from "node:assert/strict";
import { createLibraryBackup, mergeRecordsById, parseLibraryBackup } from "../src/backup.js";

const track = { id: "track-1", fileName: "track.mp3", fileSize: 100, sourceRootHandle: { private: true }, sourcePath: "C:\\Music\\track.mp3", waveform: [1, 2], bpm: 122 };

test("backup omits audio handles and regenerable waveform data", () => {
  const backup = createLibraryBackup({ tracks: [track], createdAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(backup.includesAudioFiles, false);
  assert.equal("sourceRootHandle" in backup.tracks[0], false);
  assert.equal("sourcePath" in backup.tracks[0], false);
  assert.equal("waveform" in backup.tracks[0], false);
  assert.equal(backup.tracks[0].bpm, 122);
});

test("backup document validates and survives a JSON round trip", () => {
  const backup = createLibraryBackup({ tracks: [track], playlists: [{ id: "set-1", name: "Warmup", trackIds: ["track-1"] }] });
  const restored = parseLibraryBackup(JSON.stringify(backup));
  assert.equal(restored.tracks[0].fileName, "track.mp3");
  assert.deepEqual(restored.playlists[0].trackIds, ["track-1"]);
});

test("backup parser rejects unsupported documents and duplicate track ids", () => {
  assert.throws(() => parseLibraryBackup("{}"), /формат резервной копии/i);
  const backup = createLibraryBackup({ tracks: [track, { ...track }] });
  assert.throws(() => parseLibraryBackup(backup), /повторяются ID/i);
});

test("restoring merges by ID and lets the backup version replace matching metadata", () => {
  assert.deepEqual(mergeRecordsById([{ id: "one", bpm: 120 }], [{ id: "one", bpm: 122 }, { id: "two" }]), [
    { id: "one", bpm: 122 }, { id: "two" }
  ]);
});

test("a backup accepts a full genre profile and every example of the real genre database", async () => {
  const { GENRE_ANALYSIS_TAXONOMY } = await import("../src/genre-taxonomy.js");
  const profile = Object.fromEntries(GENRE_ANALYSIS_TAXONOMY.map((genre) => [genre.name, 0.01]));
  const example = { fingerprint: "a".repeat(64), primary: "House", secondary: "", kind: "corrected", profile, profile_version: "v" };
  assert.ok(Object.keys(profile).length > 128, "the analysis taxonomy outgrew the old 128-genre limit");
  const backup = createLibraryBackup({ genreLearningExamples: [example] });
  assert.equal(parseLibraryBackup(JSON.stringify(backup)).genreLearningExamples.length, 1);
});
