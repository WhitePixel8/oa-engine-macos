import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProcessorCounts, processorThreadChoices, resolveWasmThreadCount } from "../src/compute-resources.js";

test("CPU choices expose logical processors and report physical cores separately", () => {
  const resources = normalizeProcessorCounts({
    physical_cores: 10,
    logical_processors: 16,
    physical_cores_detected: true
  });

  assert.equal(resources.physicalCores, 10);
  assert.equal(resources.logicalProcessors, 16);
  assert.equal(processorThreadChoices(resources.logicalProcessors).length, 16);
  assert.equal(processorThreadChoices(resources.logicalProcessors).at(-1), 16);
});

test("CPU choices retain the operating-system logical processor count if physical cores are unknown", () => {
  const resources = normalizeProcessorCounts({
    physical_cores: 32,
    logical_processors: 32,
    physical_cores_detected: false
  }, 32);

  assert.equal(resources.physicalCores, 1);
  assert.equal(resources.logicalProcessors, 32);
  assert.equal(processorThreadChoices(resources.logicalProcessors).length, 32);
});

test("WASM uses the assigned CPU threads only when cross-origin isolation is enabled", () => {
  assert.equal(resolveWasmThreadCount(8, true), 8);
  assert.equal(resolveWasmThreadCount(8, false), 1);
});
