import test from "node:test";
import assert from "node:assert/strict";
import { evaluateGenreCorrections } from "../src/genre-evaluation.js";

const family = (genre) => genre.toLowerCase().includes("house") || genre === "Indie Dance" ? "House" : "Techno";

test("evaluation includes corrected and confirmed labels with saved profiles", () => {
  const report = evaluateGenreCorrections([
    { kind: "corrected", primary: "Tech House", profile: { House: .7, "Tech House": .3 } },
    { kind: "corrected", primary: "House", profile: { House: .9 } },
    { kind: "accepted", primary: "House", profile: { House: .9 } },
    { kind: "corrected", primary: "Indie Dance", profile: {} }
  ], family);
  assert.equal(report.sampleSize, 3);
  assert.equal(report.exactCount, 2);
  assert.equal(report.familyCount, 3);
  assert.equal(report.exactPercent, 67);
});

test("empty correction sets report no percentage", () => {
  const report = evaluateGenreCorrections([], family);
  assert.equal(report.sampleSize, 0);
  assert.equal(report.exactPercent, null);
});

test("genre evaluation scores the main label or subgenre and separates saved pairs", () => {
  const report = evaluateGenreCorrections([
    { kind: "corrected", primary: "House", secondary: "Afro house", profile: { "Tech House": .7, House: .2, "Afro house": .1 } },
    { kind: "corrected", primary: "House", secondary: "Indie Dance", profile: { "Indie Dance": .8, House: .2 } },
    { kind: "accepted", primary: "House", secondary: "Indie Dance", profile: { House: .9 } }
  ], family);
  assert.equal(report.sampleSize, 3);
  assert.equal(report.exactCount, 2);
  assert.equal(report.familyCount, 3);
  assert.deepEqual(report.byGenre.map(({ label, total, verified }) => ({ label, total, verified })), [
    { label: "House / Afro house", total: 1, verified: 1 },
    { label: "House / Indie Dance", total: 2, verified: 2 }
  ]);
});
