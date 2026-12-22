import test from "node:test";
import assert from "node:assert/strict";
import { createGenreAnalysisCacheId, getOrComputeGenreAnalysis, isValidGenreAnalysisCacheEntry } from "../src/analysis-cache.js";

const fingerprint = "a".repeat(64);
const result = { top: [{ genre: "House", score: .8 }], profile: { House: .8 } };

test("cache ids include a valid audio fingerprint and the model version", () => {
  assert.equal(createGenreAnalysisCacheId(fingerprint, "clap-v2"), "genre:clap-v2:" + fingerprint);
  assert.equal(createGenreAnalysisCacheId("bad", "clap-v2"), "");
});

test("cached genre results are rejected when the model version changes", () => {
  const entry = { kind: "genre-analysis", fingerprint, modelVersion: "clap-v2", result };
  assert.equal(isValidGenreAnalysisCacheEntry(entry, fingerprint, "clap-v2"), true);
  assert.equal(isValidGenreAnalysisCacheEntry(entry, fingerprint, "clap-v3"), false);
});

test("the classifier result is persisted and then reused", async () => {
  const records = new Map();
  let calculations = 0;
  const options = {
    fingerprint,
    modelVersion: "clap-v2",
    read: async (id) => records.get(id),
    write: async (record) => records.set(record.id, record),
    compute: async () => { calculations += 1; return result; }
  };
  assert.equal((await getOrComputeGenreAnalysis(options)).cacheHit, false);
  assert.equal((await getOrComputeGenreAnalysis(options)).cacheHit, true);
  assert.equal(calculations, 1);
});

test("simultaneous identical tracks share one classification", async () => {
  let calculations = 0;
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const options = {
    fingerprint: "b".repeat(64), modelVersion: "clap-v2",
    read: async () => null, write: async () => {},
    compute: async () => { calculations += 1; await wait; return result; }
  };
  const first = getOrComputeGenreAnalysis(options);
  const second = getOrComputeGenreAnalysis(options);
  await Promise.resolve();
  release();
  const values = await Promise.all([first, second]);
  assert.equal(calculations, 1);
  assert.equal(values[1].cacheHit, true);
});
