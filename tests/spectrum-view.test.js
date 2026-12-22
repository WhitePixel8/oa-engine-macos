import test from "node:test";
import assert from "node:assert/strict";
import { buildPalette, decodeBytes, niceTicks, FREQUENCY_STEPS, TIME_STEPS, formatClock, formatKilohertz, ZOOM_STEPS, columnsFor } from "../src/spectrum-math.js";

test("palette runs from black to white and brightens steadily", () => {
  const palette = buildPalette();
  assert.deepEqual(Array.from(palette.slice(0, 3)), [0, 0, 0]);
  assert.deepEqual(Array.from(palette.slice(255 * 3)), [255, 255, 255]);
  const brightness = (level) => palette[level * 3] + palette[level * 3 + 1] + palette[level * 3 + 2];
  for (let level = 1; level < 256; level += 1) assert.ok(brightness(level) >= brightness(level - 1) - 1, "level " + level);
});

test("axis ticks stay on round numbers and under the limit", () => {
  assert.deepEqual(niceTicks(22050, FREQUENCY_STEPS).slice(0, 4), [0, 2000, 4000, 6000]);
  assert.ok(niceTicks(22050, FREQUENCY_STEPS).length <= 13);
  assert.deepEqual(niceTicks(90, TIME_STEPS, 6), [0, 15, 30, 45, 60, 75, 90]);
  assert.ok(niceTicks(1200, TIME_STEPS, 8).length <= 9);
});

test("formatting", () => {
  assert.equal(formatClock(75), "1:15");
  assert.equal(formatClock(0), "0:00");
  assert.equal(formatKilohertz(16000), "16");
  assert.equal(formatKilohertz(16500), "16.5");
  assert.deepEqual(Array.from(decodeBytes("AAEC/w==")), [0, 1, 2, 255]);
});

test("zoom steps grow and the time resolution follows the time zoom", () => {
  for (let index = 1; index < ZOOM_STEPS.length; index += 1) assert.ok(ZOOM_STEPS[index] > ZOOM_STEPS[index - 1]);
  assert.equal(ZOOM_STEPS[0], 1);
  assert.equal(columnsFor(1, 1025), 1400);
  assert.equal(columnsFor(2, 1025), 2800);
  assert.equal(columnsFor(16, 1025), 6000); // never more than the server allows
  assert.ok(columnsFor(16, 4097) * 4097 <= 14e6); // a long window at maximum zoom still fits the cell limit
  assert.ok(columnsFor(1, 100000) >= 100);
});
