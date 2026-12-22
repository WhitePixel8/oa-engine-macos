import assert from "node:assert/strict";
import test from "node:test";
import { waveformSeekRatio } from "../src/playback-controls.js";

test("waveform seek maps pointer position to a clamped track ratio", () => {
  const bounds = { left: 20, width: 200 };
  assert.equal(waveformSeekRatio(20, bounds), 0);
  assert.equal(waveformSeekRatio(120, bounds), .5);
  assert.equal(waveformSeekRatio(220, bounds), 1);
  assert.equal(waveformSeekRatio(300, bounds), 1);
  assert.equal(waveformSeekRatio(10, bounds), 0);
  assert.equal(waveformSeekRatio(100, { left: 0, width: 0 }), 0);
});
