import test from "node:test";
import assert from "node:assert/strict";
import { buildManualSet, buildSmartSet, harmonicScore, keyToCamelot, rateTransition } from "../src/set-builder.js";

const track = (id, genre, bpm, camelot, energy, artist = id) => ({ id, genre, bpm, camelot, energy, artist });
const library = [
  track("a", "Deep house", 118, "8A", 35), track("b", "Deep house", 120, "8A", 45), track("c", "Deep house", 121, "9A", 50),
  track("d", "Tech house", 124, "9A", 65), track("e", "Tech house", 125, "10A", 72), track("f", "Tech house", 126, "10A", 80),
  track("g", "Tech house", 126, "3B", 85), track("h", "Techno", 140, "5A", 90), track("i", "Deep house", 119, "8B", 40)
];

test("harmonic scores follow the Camelot wheel", () => {
  assert.equal(harmonicScore("8A", "8A"), 1);
  assert.equal(harmonicScore("8A", "9A"), 0.9);
  assert.equal(harmonicScore("8A", "8B"), 0.9);
  assert.equal(harmonicScore("8A", "10A"), 0.55);
  assert.equal(harmonicScore("8A", "3B"), 0);
  assert.equal(harmonicScore("8A", null), 0.4);
});

test("transitions are rated by key and tempo step", () => {
  assert.equal(rateTransition(library[0], library[1]).quality, "good");
  assert.equal(rateTransition(library[5], library[6]).quality, "hard");
});

test("manual mode only filters by genre, bpm and key", () => {
  const set = buildManualSet(library, { genreFrom: "Deep house", genreTo: "Tech house", minBpm: 119, maxBpm: 125, keys: ["8A", "9A", "10A"] });
  assert.deepEqual(set.tracks.map((item) => item.id), ["b", "c", "d", "e"]);
});

test("smart mode starts in the first genre, ends in the second and keeps transitions smooth", () => {
  const set = buildSmartSet(library, { genreFrom: "Deep house", genreTo: "Tech house", length: 6, arc: "up", random: () => 0 });
  assert.equal(set.tracks.length, 6);
  assert.equal(set.tracks[0].genre, "Deep house");
  assert.equal(set.tracks.at(-1).genre, "Tech house");
  assert.ok(!set.tracks.some((item) => item.id === "h"), "techno is not in the deep->tech house path");
  assert.equal(new Set(set.tracks.map((item) => item.id)).size, 6);
});

test("manual mode orders by the chosen sort", () => {
  const byBpm = buildManualSet(library, { genreFrom: "Tech house", sort: "bpm-desc" });
  assert.deepEqual(byBpm.tracks.map((item) => item.bpm), [126, 126, 125, 124]);
  const byKey = buildManualSet(library, { genreFrom: "Tech house", sort: "key" });
  assert.equal(byKey.tracks[0].id, "g");
});

test("smart mode starts from the chosen track when it fits the limits", () => {
  const set = buildSmartSet(library, { genreFrom: "Deep house", length: 3, startTrackId: "c", random: () => 0 });
  assert.equal(set.tracks[0].id, "c");
});

import { genreColor } from "../src/genre-taxonomy.js";

test("subgenres share the colour of their branch, separate branches differ", () => {
  assert.equal(genreColor("Afro Tech"), genreColor("Afro house"));
  assert.equal(genreColor("Deep house"), genreColor("House"));
  assert.notEqual(genreColor("Afro house"), genreColor("House"));
  assert.notEqual(genreColor("Techno"), genreColor("House"));
  assert.notEqual(genreColor("Trance"), genreColor("Techno"));
});

test("musical key tags convert to Camelot", () => {
  const cases = { "8a": "8A", Am: "8A", "A minor": "8A", C: "8B", "F#m": "11A", Bb: "6B", Ebm: "2A", nonsense: null };
  for (const [raw, expected] of Object.entries(cases)) assert.equal(keyToCamelot(raw), expected, raw);
});
