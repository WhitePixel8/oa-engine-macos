import test from "node:test";
import assert from "node:assert/strict";
import { exportFolderForTrack, requiresGenreReview, summarizeExportPlan } from "../src/export-plan.js";
import { isAcapellaName } from "../src/metadata.js";
import { buildGenreLearningExample } from "../src/genre-learning.js";

test("uncertain and unscanned genres are routed to review, not guessed folders", () => {
  const folders = [];
  assert.equal(exportFolderForTrack({ genre: "House" }, folders), "Needs review");
  assert.equal(exportFolderForTrack({ genre: "House", genreResult: { confidence: "low" } }, folders), "Needs review");
  assert.equal(requiresGenreReview({ genre: "" }), true);
});

test("confident model results and manual labels keep their selected destination", () => {
  const folders = [];
  assert.equal(exportFolderForTrack({ genre: "Tech House", genreResult: { confidence: "high", top: [{ genre: "Tech House" }] } }, folders), "Tech House");
  assert.equal(exportFolderForTrack({ genre: "Indie Dance", genreVerified: true }, folders), "Indie Dance");
});

test("an embedded genre that conflicts with a confident model result needs review", () => {
  const track = { genre: "House", genreOrigin: "embedded", genreResult: { confidence: "high", top: [{ genre: "Tech House" }] } };
  assert.equal(requiresGenreReview(track), true);
  assert.equal(exportFolderForTrack(track, []), "Needs review");
});

test("export summary groups folders and reports review and collision counts", () => {
  assert.deepEqual(summarizeExportPlan([
    { relativeDirectory: "House", requiresReview: false },
    { relativeDirectory: "Needs review", requiresReview: true, hadCollision: true },
    { relativeDirectory: "House", requiresReview: false }
  ]), {
    trackCount: 3, reviewCount: 1, collisionCount: 1,
    folders: [{ name: "House", count: 2 }, { name: "Needs review", count: 1 }]
  });
});

test("acapella is a track type: own export folder, never reviewed as a genre, never trained on", () => {
  const track = { isAcapella: true, genre: "", genreResult: null, audioFingerprint: "abc", genreOrigin: "manual" };
  assert.equal(requiresGenreReview(track), false);
  assert.equal(exportFolderForTrack(track, []), "Acapella");
  assert.equal(buildGenreLearningExample({ ...track, genre: "House", genreResult: { profile: { House: 1 } } }, "corrected"), null);
  assert.equal(isAcapellaName("Artist - Song (Acapella).wav"), true);
  assert.equal(isAcapellaName("Artist - Song (A Cappella)"), true);
  assert.equal(isAcapellaName("Artist - Capella House Mix"), false);
});
