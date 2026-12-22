import test from "node:test";
import assert from "node:assert/strict";
import { describeFormat, formatMatchesFilter, isAlreadyInTargetFormat, readAudioFormat } from "../src/audio-format.js";

const asFile = (bytes, name) => new Blob([Uint8Array.from(bytes)], { name });
const le16 = (v) => [v & 255, v >> 8];
const le32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
const be16 = (v) => [v >> 8, v & 255];
const be32 = (v) => [(v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255];
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

function wav({ rate, bits, tag = 1, junk = false }) {
  const fmt = [...ascii("fmt "), ...le32(16), ...le16(tag), ...le16(2), ...le32(rate), ...le32(rate * 2 * bits / 8), ...le16(2 * bits / 8), ...le16(bits)];
  const junkChunk = junk ? [...ascii("JUNK"), ...le32(5), 1, 2, 3, 4, 5, 0] : [];
  return [...ascii("RIFF"), ...le32(100), ...ascii("WAVE"), ...junkChunk, ...fmt, ...ascii("data"), ...le32(0)];
}

test("WAV: integer, float and a header that starts with a JUNK chunk", async () => {
  assert.deepEqual(await readAudioFormat(asFile(wav({ rate: 48000, bits: 24 }))), { container: "wav", channels: 2, sampleRate: 48000, bitDepth: 24, float: false });
  const floatWav = await readAudioFormat(asFile(wav({ rate: 44100, bits: 32, tag: 3, junk: true })));
  assert.equal(floatWav.bitDepth, 32);
  assert.equal(floatWav.float, true);
  assert.equal(floatWav.sampleRate, 44100);
});

test("AIFF: 80-bit extended sample rate and bit depth", async () => {
  const aiff = (rateBytes, bits) => [...ascii("FORM"), ...be32(100), ...ascii("AIFF"), ...ascii("COMM"), ...be32(18), ...be16(2), ...be32(1000), ...be16(bits), ...rateBytes];
  const format = await readAudioFormat(asFile(aiff([0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0], 24)));
  assert.equal(format.sampleRate, 44100);
  assert.equal(format.bitDepth, 24);
  assert.equal((await readAudioFormat(asFile(aiff([0x40, 0x0e, 0xbb, 0x80, 0, 0, 0, 0, 0, 0], 16)))).sampleRate, 48000);
});

test("FLAC: STREAMINFO sample rate, channels and bit depth", async () => {
  // 44100 Hz = 0xAC44 << 4 | channels-1 (1) << 1 | (bps-1)>>4 ; 24 bit -> bps-1 = 23
  const rate = 44100;
  const packed = [(rate >> 12) & 255, (rate >> 4) & 255, ((rate & 15) << 4) | (1 << 1) | (23 >> 4), ((23 & 15) << 4)];
  const bytes = [...ascii("fLaC"), 0, 0, 0, 34, 0, 16, 0, 16, 0, 0, 0, 0, 0, 0, ...packed, 0, 0, 0, 0, 0, 0, 0, 0];
  assert.deepEqual(await readAudioFormat(asFile(bytes)), { container: "flac", sampleRate: 44100, channels: 2, bitDepth: 24, float: false });
});

test("MP3 has a sample rate but no bit depth; unknown data is null", async () => {
  const id3 = [...ascii("ID3"), 4, 0, 0, 0, 0, 0, 4, 1, 2, 3, 4];
  const frame = [0xff, 0xfb, 0x90, 0x00]; // MPEG1 layer 3, 44.1 kHz
  const format = await readAudioFormat(asFile([...id3, ...frame, 0, 0, 0, 0]));
  assert.equal(format.sampleRate, 44100);
  assert.equal(format.bitDepth, null);
  assert.equal(await readAudioFormat(asFile([1, 2, 3])), null);
});

test("filters, descriptions and the already-converted check", () => {
  const f24 = { container: "wav", sampleRate: 44100, bitDepth: 24, float: false };
  const f32 = { container: "wav", sampleRate: 48000, bitDepth: 32, float: true };
  const mp3 = { container: "mp3", sampleRate: 44100, bitDepth: null, float: false };
  assert.equal(formatMatchesFilter(f24, "bits-24"), true);
  assert.equal(formatMatchesFilter(f32, "bits-24"), false);
  assert.equal(formatMatchesFilter(f32, "rate-48000"), true);
  assert.equal(formatMatchesFilter({ ...f24, sampleRate: 96000 }, "rate-other"), true);
  assert.equal(formatMatchesFilter(mp3, "lossy"), true);
  assert.equal(describeFormat(f24), "24-bit · 44.1 kHz");
  assert.equal(describeFormat(f32), "32-bit float · 48 kHz");
  assert.equal(isAlreadyInTargetFormat(f24, 24, 44100), true);
  assert.equal(isAlreadyInTargetFormat(f24, 24, 48000), false);
  assert.equal(isAlreadyInTargetFormat(f24, 16, 0), false);
  assert.equal(isAlreadyInTargetFormat(f32, 32, 0), true);
});

test("converter accepts any audio and the WhatsApp .mp3.mpeg name", async () => {
  const { isConvertibleInput, stripAudioExtensions } = await import("../src/audio-format.js");
  for (const name of ["a.mp3", "a.M4A", "a.ogg", "a.opus", "Around - MOTT, Eladr Stuff Remix.mp3.mpeg", "a.mpeg"]) assert.equal(isConvertibleInput(name), true, name);
  for (const name of ["a.txt", "a.jpg", "a"]) assert.equal(isConvertibleInput(name), false, name);
  assert.equal(stripAudioExtensions("Around - MOTT, Eladr Stuff Remix.mp3.mpeg"), "Around - MOTT, Eladr Stuff Remix");
  assert.equal(stripAudioExtensions("Mr. Smith 2.0 Remix.wav"), "Mr. Smith 2.0 Remix");
  assert.equal(stripAudioExtensions("song.v2"), "song.v2");
});
