import test from "node:test";
import assert from "node:assert/strict";
import { applyDisplay, normalizeDisplay } from "../src/display-scale.js";

function fakeRoot() {
  const properties = {};
  return { style: { zoom: "", setProperty: (name, value) => { properties[name] = value; } }, dataset: {}, properties };
}

test("sizes stay in range, move in fine steps for a smooth glide, and unknown values fall back to normal", () => {
  assert.deepEqual(normalizeDisplay({ app: 300, text: 10, rows: "huge" }), { app: 130, text: 85, rows: "normal" });
  assert.deepEqual(normalizeDisplay({ app: "112", text: 127.34, rows: "compact" }), { app: 112, text: 127.3, rows: "compact" });
  assert.deepEqual(normalizeDisplay({ app: "", text: null }), { app: 100, text: 100, rows: "normal" });
  assert.deepEqual(normalizeDisplay(null), { app: 100, text: 100, rows: "normal" });
});

test("each setting touches only its own handle on the page", () => {
  const root = fakeRoot();
  applyDisplay({ app: 120, text: 130, rows: "spacious" }, root);
  assert.equal(root.style.zoom, "", "the program size is the window's own zoom, never a CSS zoom on the page");
  assert.equal(root.properties["--track-text"], "1.3");
  assert.equal(root.dataset.trackRows, "spacious");
  applyDisplay({}, root);
  assert.equal(root.properties["--track-text"], "1");
  assert.equal("trackRows" in root.dataset, false);
});
