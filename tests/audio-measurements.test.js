import assert from "node:assert/strict";
import test from "node:test";
import { analyzeAudioMeasurements } from "../src/audio-measurements.js";

test("audio measurement jobs return only requested metrics plus optional waveforms", () => {
  const sampleRate = 11025;
  const samples = Float32Array.from({ length: sampleRate * 3 }, (_, index) => .4 * Math.sin(2 * Math.PI * 110 * index / sampleRate));
  const results = analyzeAudioMeasurements(samples, sampleRate, ["energy", "waveform"]);
  assert.equal(typeof results.energy.value, "number");
  assert.equal(results.waveform.length, 128);
  assert.equal(results.waveformBands.length, 1024);
  assert.equal(Object.hasOwn(results, "bpm"), false);
  assert.equal(Object.hasOwn(results, "key"), false);
});
