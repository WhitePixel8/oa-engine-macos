import test from "node:test";
import assert from "node:assert/strict";
import { autoConfirmGenreTracks, applyGenrePairToTracks, confirmGenreTracks, useLocalGenreTracks } from "../src/genre-batch.js";
import { GENRE_EMBEDDING_VERSION } from "../src/genre-learning.js";

const profile = { House: .5, "Tech House": .3, "Indie Dance": .2 };
const embedding = Array.from({ length: 512 }, (_, index) => index === 0 ? 1 : 0);
const fingerprint = (letter) => letter.repeat(64);

test("bulk genre labeling only prepares examples for changed analyzed genres", () => {
  const tracks = [
    {
      id: "corrected", genre: "House", genreSecondary: "", genreOrigin: "model", analysisTasks: { bpm: "done" },
      audioFingerprint: fingerprint("a"), genreResult: { profile, embedding }
    },
    {
      id: "accepted", genre: "Tech House", genreSecondary: "Indie Dance", genreOrigin: "model",
      audioFingerprint: fingerprint("b"), genreResult: { profile, embedding }
    },
    { id: "not-analyzed", genre: "House", genreSecondary: "" }
  ];

  const result = applyGenrePairToTracks(tracks, "Tech House", "Indie Dance");

  assert.equal(result.updatedCount, 3);
  assert.deepEqual(result.examples.map(({ kind, primary, secondary, embedding_version }) => ({ kind, primary, secondary, embedding_version })), [
    { kind: "corrected", primary: "Tech House", secondary: "Indie Dance", embedding_version: GENRE_EMBEDDING_VERSION }
  ]);
  assert.deepEqual(tracks.map(({ genre, genreSecondary, genreVerified, analysisStatus }) => ({ genre, genreSecondary, genreVerified, analysisStatus })), [
    { genre: "Tech House", genreSecondary: "Indie Dance", genreVerified: true, analysisStatus: "ready" },
    { genre: "Tech House", genreSecondary: "Indie Dance", genreVerified: true, analysisStatus: "ready" },
    { genre: "Tech House", genreSecondary: "Indie Dance", genreVerified: true, analysisStatus: "ready" }
  ]);
  assert.equal(tracks[0].analysisTasks.genre, "done");
  assert.equal(tracks[1].genreOrigin, "accepted");
});

test("bulk genre labeling rejects a missing primary genre", () => {
  assert.throws(() => applyGenrePairToTracks([], ""), /основной жанр/);
});

test("confirms each selected track's existing genre without replacing labels", () => {
  const tracks = [
    {
      id: "analyzed", genre: "House", genreSecondary: "Afro House", genreOrigin: "model",
      audioFingerprint: fingerprint("a"), genreResult: { profile, embedding }
    },
    { id: "pending", genre: "Techno", genreOrigin: "hybrid" },
    {
      id: "manual", genre: "Indie Dance", genreOrigin: "manual",
      audioFingerprint: fingerprint("b"), genreResult: { profile, embedding }
    },
    { id: "blank", genre: "" }
  ];

  const result = confirmGenreTracks(tracks);

  assert.deepEqual({ confirmedCount: result.confirmedCount, skippedCount: result.skippedCount, pendingCount: result.pendingCount }, {
    confirmedCount: 3, skippedCount: 1, pendingCount: 1
  });
  assert.deepEqual(result.examples.map(({ kind, primary, secondary }) => ({ kind, primary, secondary })), [
    { kind: "accepted", primary: "House", secondary: "Afro House" },
    { kind: "corrected", primary: "Indie Dance", secondary: "" }
  ]);
  assert.deepEqual(tracks.slice(0, 3).map(({ genre, genreOrigin, genreVerified }) => ({ genre, genreOrigin, genreVerified })), [
    { genre: "House", genreOrigin: "accepted", genreVerified: true },
    { genre: "Techno", genreOrigin: "accepted", genreVerified: true },
    { genre: "Indie Dance", genreOrigin: "manual", genreVerified: true }
  ]);
});

test("moves selected local genre suggestions into the final field without confirming them", () => {
  const tracks = [
    {
      id: "local-prediction", genre: "", genreSecondary: "", genreOrigin: "model", genreVerified: false,
      localGenre: "Gospel House", localGenreSecondary: "Gospel House", audioFingerprint: fingerprint("c"),
      genreResult: { profile, embedding }, analysisTasks: { bpm: "done" }, hybridStatus: "error",
      hybridError: "search failed", analysisError: "Гибридная сверка недоступна"
    },
    { id: "no-prediction", genre: "", localGenre: "" },
    {
      id: "manual", genre: "House", genreOrigin: "manual", genreVerified: true,
      localGenre: "Gospel House"
    }
  ];

  const result = useLocalGenreTracks(tracks);

  assert.deepEqual({
    updatedCount: result.updatedCount,
    skippedNoPredictionCount: result.skippedNoPredictionCount,
    skippedProtectedCount: result.skippedProtectedCount
  }, { updatedCount: 1, skippedNoPredictionCount: 1, skippedProtectedCount: 1 });
  assert.deepEqual({
    genre: tracks[0].genre,
    genreSecondary: tracks[0].genreSecondary,
    genreOrigin: tracks[0].genreOrigin,
    genreVerified: tracks[0].genreVerified,
    analysisTask: tracks[0].analysisTasks.genre,
    hybridStatus: tracks[0].hybridStatus,
    hybridError: tracks[0].hybridError,
    analysisError: tracks[0].analysisError
  }, {
    genre: "Gospel House",
    genreSecondary: "",
    genreOrigin: "model",
    genreVerified: false,
    analysisTask: "done",
    hybridStatus: "local",
    hybridError: "",
    analysisError: ""
  });
  assert.equal(tracks[2].genre, "House");
});

test("automatically confirms only confident unverified analysis genres", () => {
  const tracks = [
    {
      id: "local-medium", genre: "Gospel House", genreOrigin: "model", genreVerified: false,
      audioFingerprint: fingerprint("d"), genreResult: { profile, embedding, confidence: "medium" }
    },
    {
      id: "online-source", genre: "Tech House", genreOrigin: "hybrid", genreVerified: false,
      audioFingerprint: fingerprint("e"), genreResult: { profile, embedding },
      hybridResult: {
        final_genre: "Tech House", genre_confidence: "high",
        source_results: [{ source: "beatport", genre: "Tech House", match_score: .95 }]
      }
    },
    {
      id: "uncertain", genre: "House", genreOrigin: "model", genreVerified: false,
      genreResult: { profile, confidence: "low" }
    },
    { id: "manual", genre: "House", genreOrigin: "manual", genreVerified: true, genreResult: { profile } }
  ];

  const result = autoConfirmGenreTracks(tracks);

  assert.deepEqual({
    acceptedCount: result.acceptedCount,
    skippedUncertainCount: result.skippedUncertainCount,
    skippedProtectedCount: result.skippedProtectedCount
  }, { acceptedCount: 2, skippedUncertainCount: 1, skippedProtectedCount: 1 });
  assert.deepEqual(result.examples.map(({ kind, primary }) => ({ kind, primary })), [
    { kind: "accepted", primary: "Gospel House" },
    { kind: "source", primary: "Tech House" }
  ]);
  assert.equal(tracks[0].genreOrigin, "accepted");
  assert.equal(tracks[0].genreVerified, true);
  assert.equal(tracks[2].genreVerified, false);
  assert.equal(tracks[3].genre, "House");
});
