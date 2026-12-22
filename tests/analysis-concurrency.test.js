import assert from "node:assert/strict";
import test from "node:test";
import { distributeComputeWorkers, hasConcurrencyCapacity, resolveComputeWorkerCount, resolveGenreWorkerCount, resolveTrackConcurrency, resolveWaveformConcurrency, runConcurrentQueue } from "../src/analysis-concurrency.js";

test("CPU worker count and track concurrency are independent limits", () => {
  assert.equal(resolveComputeWorkerCount("8", 12), 8);
  assert.equal(resolveComputeWorkerCount("30", 32), 30);
  assert.equal(resolveComputeWorkerCount("30", 16), 16);
  assert.equal(resolveTrackConcurrency("4", 12, 12), 4);
  assert.equal(resolveTrackConcurrency("4", 12, 2), 2);
  assert.equal(resolveTrackConcurrency("3", 16, 3), 3);
  assert.equal(resolveTrackConcurrency("4", 16, 4), 4);
  assert.equal(hasConcurrencyCapacity(2, resolveTrackConcurrency("4", 16)), true);
  assert.equal(hasConcurrencyCapacity(4, resolveTrackConcurrency("4", 16)), false);
  assert.equal(resolveComputeWorkerCount("auto", 8), 8);
  assert.equal(resolveTrackConcurrency("auto", 8, 20), 4);
  assert.equal(resolveGenreWorkerCount(4, 4, 16), 1);
  assert.equal(resolveGenreWorkerCount(4, 2, 16), 1);
  assert.equal(resolveGenreWorkerCount(4, 8, 4), 1);
  assert.equal(resolveGenreWorkerCount(12, 8, null), 1);
  assert.equal(resolveWaveformConcurrency(2, 8), 1);
  assert.equal(resolveWaveformConcurrency(4, 8), 1);
  assert.equal(resolveWaveformConcurrency(8, 8), 2);
  assert.equal(resolveWaveformConcurrency(16, 8), 3);
  assert.equal(resolveWaveformConcurrency(32, 2), 2);
  assert.equal(resolveWaveformConcurrency(16, 0), 0);
  assert.deepEqual([0, 1, 2].map((index) => distributeComputeWorkers(8, 3, index)), [3, 3, 2]);
  assert.deepEqual([0, 1, 2, 3].map((index) => distributeComputeWorkers(2, 4, index)), [1, 1, 1, 1]);
});

test("track queue runs the selected number of jobs concurrently", async () => {
  let active = 0;
  let peak = 0;
  const started = [];
  await runConcurrentQueue(Array.from({ length: 7 }, (_, index) => index), 4, async (item) => {
    started.push(item);
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
  });

  assert.equal(peak, 4);
  assert.deepEqual(started.slice(0, 4), [0, 1, 2, 3]);
  assert.equal(started.length, 7);
});

test("large track queues stay bounded and process every item", async () => {
  let active = 0;
  let peak = 0;
  let completed = 0;
  await runConcurrentQueue(Array.from({ length: 300 }, (_, index) => index), 4, async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    completed += 1;
    active -= 1;
  });

  assert.equal(completed, 300);
  assert.equal(peak, 4);
});

test("aborting the track queue prevents it from starting more work", async () => {
  const controller = new AbortController();
  const started = [];
  let releaseActive;
  const activeWork = new Promise((resolve) => { releaseActive = resolve; });
  const queueRun = runConcurrentQueue(Array.from({ length: 8 }, (_, index) => index), 3, async (item) => {
    started.push(item);
    await activeWork;
  }, controller.signal);

  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  releaseActive();
  await queueRun;

  assert.equal(started.length, 3);
});

test("auto budgets four threads per grid on eight cores while respecting manual settings", () => {
  assert.equal(resolveTrackConcurrency("auto", 8, 20, true), 2);
  assert.equal(resolveTrackConcurrency("auto", 8, 1, true), 1);
  assert.equal(resolveTrackConcurrency("4", 8, 20, true), 4);
  assert.equal(resolveTrackConcurrency("auto", 16, 20, true), 4);
});
