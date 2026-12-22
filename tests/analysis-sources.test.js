import assert from "node:assert/strict";
import test from "node:test";
import { catalogueTasks, migrateAnalysisSourcePreferences, remoteAnalysisSources, selectedAnalysisSources } from "../src/analysis-sources.js";

test("a fresh start has every source enabled", () => {
  const all = { local: true, beatport: true, spotify: true, web: true, acoustid: true };
  assert.deepEqual(migrateAnalysisSourcePreferences(null), all);
  assert.deepEqual(migrateAnalysisSourcePreferences("not json"), all);
});

test("selected sources are independent and remote providers can be disabled separately", () => {
  const preferences = { local: true, beatport: false, spotify: true, web: true };
  assert.deepEqual(selectedAnalysisSources(preferences), ["local", "spotify", "web"]);
  assert.deepEqual(remoteAnalysisSources(preferences), ["spotify", "web"]);
});

test("saved source preferences preserve explicit all-off selection", () => {
  assert.deepEqual(migrateAnalysisSourcePreferences('{"local":false,"beatport":false,"spotify":false}'), {
    local: false, beatport: false, spotify: false, web: false, acoustid: false
  });
});

test("technical scans stay local with every catalogue enabled", () => {
  const sources = migrateAnalysisSourcePreferences(null);
  for (const tasks of [["bpm", "cues"], ["bpm"], ["cues"], ["key", "bpm", "energy"]]) {
    assert.deepEqual(catalogueTasks(tasks, sources), []);
  }
  const mixed = ["bpm", "cues", "genre"];
  assert.deepEqual(catalogueTasks(mixed, sources), ["genre"]);
  assert.deepEqual(catalogueTasks(mixed, sources, true), []);
  assert.deepEqual(catalogueTasks(mixed, {local:true}), []);
});
