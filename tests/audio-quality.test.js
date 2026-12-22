import test from "node:test";
import assert from "node:assert/strict";
import { bestFirst, compareQuality, extensionOf, isLossless, whyWorse } from "../src/audio-quality.js";

test("lossless formats are told from compressed ones", () => {
  assert.equal(extensionOf("Song (Extended Mix).WAV"), "wav");
  assert.equal(extensionOf("noextension"), "");
  for (const name of ["a.wav", "a.AIFF", "a.aif", "a.flac"]) assert.equal(isLossless(name), true, name);
  for (const name of ["a.mp3", "a.m4a", "a.ogg", "a.opus", "a.wma", "a.aac"]) assert.equal(isLossless(name), false, name);
});

test("a WAV beats an MP3 even when the MP3 file is the bigger one", () => {
  assert.ok(compareQuality({ name: "a.wav", size: 5_000_000 }, { name: "a.mp3", size: 12_000_000 }) > 0);
  assert.ok(compareQuality({ name: "a.mp3", size: 12_000_000 }, { name: "a.wav", size: 5_000_000 }) < 0);
});

test("two files of the same kind: the one with more megabytes is the better one", () => {
  assert.ok(compareQuality({ name: "a.mp3", size: 9_000_000 }, { name: "b.mp3", size: 6_000_000 }) > 0);
  assert.ok(compareQuality({ name: "a.wav", size: 40_000_000 }, { name: "b.flac", size: 30_000_000 }) > 0);
  assert.equal(compareQuality({ name: "a.mp3", size: 7 }, { name: "b.mp3", size: 7 }), 0);
});

test("best copy comes first and ties keep their order", () => {
  const copies = [{ name: "x.mp3", size: 7_000_000 }, { name: "x.wav", size: 50_000_000 }, { name: "x (1).mp3", size: 9_000_000 }, { name: "y.mp3", size: 7_000_000 }];
  assert.deepEqual(bestFirst(copies).map((copy) => copy.name), ["x.wav", "x (1).mp3", "x.mp3", "y.mp3"]);
  assert.deepEqual(bestFirst([{ name: "a.mp3", size: 1 }, { name: "b.mp3", size: 1 }]).map((copy) => copy.name), ["a.mp3", "b.mp3"]);
});

test("the reason a copy is worse", () => {
  assert.equal(whyWorse({ name: "a.mp3", size: 9 }, { name: "a.wav", size: 5 }), "со сжатием");
  assert.equal(whyWorse({ name: "a.mp3", size: 6 }, { name: "b.mp3", size: 9 }), "меньше размер");
  assert.equal(whyWorse({ name: "a.mp3", size: 9 }, { name: "b.mp3", size: 9 }), "");
});
