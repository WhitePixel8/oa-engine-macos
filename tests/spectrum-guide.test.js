import test from "node:test";
import assert from "node:assert/strict";
import { BANDS, QUALITY_MARKS, bandAt, explainPoint, levelWord, markBelow, nearestMark } from "../src/spectrum-guide.js";

test("zones cover every frequency without gaps or overlaps", () => {
  for (let index = 1; index < BANDS.length; index += 1) assert.equal(BANDS[index].from, BANDS[index - 1].to);
  assert.equal(bandAt(10).name.startsWith("Инфразвук"), true);
  assert.match(bandAt(50).name, /Саб-бас/);
  assert.match(bandAt(1000).name, /Средние/);
  assert.match(bandAt(12000).name, /воздух/);
  assert.match(bandAt(21000).name, /Ультразвук/);
});

test("quality marks rise with the bitrate", () => {
  for (let index = 1; index < QUALITY_MARKS.length; index += 1) assert.ok(QUALITY_MARKS[index].hz > QUALITY_MARKS[index - 1].hz);
  assert.equal(nearestMark(16000).label, "MP3 128 kbps");
  assert.equal(nearestMark(20500).label, "MP3 320 kbps");
  assert.equal(markBelow(17000).label, "MP3 128 kbps");
  assert.equal(markBelow(5000), null);
});

test("level words", () => {
  assert.equal(levelWord(-10), "очень громкий звук");
  assert.equal(levelWord(-50), "громкий звук");
  assert.equal(levelWord(-70), "тихий звук");
  assert.equal(levelWord(-90), "едва слышный звук или шум");
  assert.match(levelWord(-120), /тишина/);
});

const base = { decibel: -60, nyquist: 22050 };

test("sound above a mark proves the file is better than that format", () => {
  const info = explainPoint(18000, { ...base, present: true });
  assert.match(info.notes.join(" "), /не «MP3 128 kbps»|не «MP3 160 kbps»/);
});

test("lossless files get the 'it would be MP3 ...' hint", () => {
  const info = explainPoint(16000, { ...base, present: true, lossless: true });
  assert.match(info.notes[0], /Файл без потерь/);
  assert.match(info.notes[0], /MP3 128 kbps/);
});

test("silence suggests the format that cuts here", () => {
  const info = explainPoint(16200, { decibel: -130, nyquist: 22050, present: false });
  assert.match(info.notes[0], /MP3 128 kbps/);
});

test("the detected cutoff of a fake lossless file is explained", () => {
  const info = explainPoint(16100, { ...base, present: false, cutoff: 16100, verdict: "lossless_fake", estimate: 128 });
  const text = info.notes.join(" ");
  assert.match(text, /обрывается/);
  assert.match(text, /сжатый звук/);
  assert.match(text, /128/);
});

test("the very edge of the spectrum is explained by the sample rate", () => {
  assert.match(explainPoint(22000, { ...base, present: true }).notes[0], /частотой дискретизации \(44,1 кГц\)/);
});
