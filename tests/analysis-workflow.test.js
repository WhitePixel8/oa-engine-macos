import test from "node:test";
import assert from "node:assert/strict";
import { AUTO_CUE_VERSION, mergeAutoCues, isAnalysisTaskDone, pendingAnalysisTasks, processAnalysisEntry } from "../src/analysis-workflow.js";

test("confirmed genres still request a local profile until one is saved", () => {
  const confirmed = {
    genre: "House", genreOrigin: "accepted", genreVerified: true,
    analysisTasks: { genre: "done" }
  };

  assert.equal(isAnalysisTaskDone(confirmed, "genre"), false);
  assert.deepEqual(pendingAnalysisTasks(confirmed, ["genre"]), ["genre"]);
  assert.equal(isAnalysisTaskDone({
    ...confirmed, audioFingerprint: "fingerprint", genreResult: { profile: { House: 1 } }
  }, "genre"), true);
});

test("catalogue work overlaps the next local track without delaying it", async () => {
  const events = [];
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const local = async id => { events.push("local " + id); };
  const enqueue = id => {
    events.push("queued " + id);
    pending.then(() => events.push("answer " + id));
    return true;
  };
  for (const track of ["a", "b"]) {
    await processAnalysisEntry({ track, tasks: ["genre"], hybridTasks: ["genre"] }, local, enqueue);
  }
  assert.deepEqual(events, ["local a", "queued a", "local b", "queued b"]);
  finish();
  await pending;
  assert.deepEqual(events.slice(-2), ["answer a", "answer b"]);
});

test("stop and local-only tasks never enqueue a lookup", async () => {
  const controller = new AbortController();
  const fail = () => assert.fail("unexpected online lookup");
  await processAnalysisEntry({ tasks: ["cues"], hybridTasks: [] }, async () => {}, fail);
  await processAnalysisEntry({ tasks: ["genre"], hybridTasks: ["genre"] }, () => controller.abort(), fail, controller.signal);
});

test("online-only genre search does not run audio analysis", async () => {
  const entry = { tasks: [], hybridTasks: ["genre"] };
  await processAnalysisEntry(entry, () => assert.fail("unexpected audio job"), () => true);
  assert.equal(entry.external, true);
});

test("a completed scan of a previous cue version is stale", () => {
  const track = { analysisTasks: { cues: "done" }, autoCues: { version: AUTO_CUE_VERSION - 1 } };
  assert.deepEqual(pendingAnalysisTasks(track, ["cues"]), ["cues"]);
  track.autoCues.version = AUTO_CUE_VERSION;
  assert.deepEqual(pendingAnalysisTasks(track, ["cues"]), []);
});

test("manual pads survive unreliable grids, collisions and duplicate positions", () => {
  const own = { num: 2, kind: "manual", time: 15 };
  const previous = { cues: [own, { num: 1, time: 10 }] };
  assert.deepEqual(mergeAutoCues(previous, null), { version: AUTO_CUE_VERSION, cues: [own] });
  const first = { num: 0, time: 0 };
  const result = { bpm: 120, cues: [first, { num: 1, time: 15.02 }, { num: 2, time: 30 }] };
  assert.deepEqual(mergeAutoCues(previous, result).cues, [first, own]);
  assert.equal(mergeAutoCues(null, null), null);
});
