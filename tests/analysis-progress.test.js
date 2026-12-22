import assert from "node:assert/strict";
import test from "node:test";
import { monotonicProgress, progressForTask } from "../src/analysis-progress.js";

test("track progress is monotonic while an analysis is active", () => {
  assert.equal(monotonicProgress({ value: 42, state: "active" }, 17), 42);
  assert.equal(monotonicProgress({ value: 42, state: "error" }, 51), 51);
  assert.equal(monotonicProgress({ value: 42, state: "done" }, 0), 0);
});

test("task stages map deterministically below the reserved completion range", () => {
  assert.equal(progressForTask(0, 2, 0, 90), 0);
  assert.equal(progressForTask(0, 2, 1, 90), 45);
  assert.equal(progressForTask(1, 2, 1, 90), 90);
  assert.equal(progressForTask(8, 2, 3, 95), 95);
});
