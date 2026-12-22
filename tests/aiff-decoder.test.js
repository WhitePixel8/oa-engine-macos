import test from "node:test";
import assert from "node:assert/strict";
import { decodeAiffPcm, encodePcmWav } from "../src/aiff-decoder.js";

function makeAiff() {
  const buffer = new ArrayBuffer(62);
  const view = new DataView(buffer);
  const writeText = (offset, text) => new TextEncoder().encodeInto(text, new Uint8Array(buffer, offset, text.length));
  writeText(0, "FORM");
  view.setUint32(4, buffer.byteLength - 8, false);
  writeText(8, "AIFF");
  writeText(12, "COMM");
  view.setUint32(16, 18, false);
  view.setUint16(20, 2, false);
  view.setUint32(22, 2, false);
  view.setUint16(26, 16, false);
  const exponent = 16383 + 15;
  const mantissa = BigInt(Math.round(44100 / 2 ** 15 * 2 ** 63));
  view.setUint16(28, exponent, false);
  view.setUint32(30, Number(mantissa >> 32n), false);
  view.setUint32(34, Number(mantissa & 0xffffffffn), false);
  writeText(38, "SSND");
  view.setUint32(42, 16, false);
  view.setUint32(46, 0, false);
  view.setUint32(50, 0, false);
  view.setInt16(54, -32768, false);
  view.setInt16(56, 32767, false);
  view.setInt16(58, 0, false);
  view.setInt16(60, 16384, false);
  return buffer;
}

test("decodes uncompressed stereo AIFF PCM and wraps it as WAV for playback", async () => {
  const decoded = decodeAiffPcm(makeAiff());
  assert.equal(decoded.sampleRate, 44100);
  assert.equal(decoded.frameCount, 2);
  assert.equal(decoded.channels.length, 2);
  assert.equal(decoded.channels[0][0], -1);
  assert.equal(decoded.channels[0][1], 0);
  assert.ok(decoded.channels[1][0] > 0.99);
  assert.equal(decoded.channels[1][1], 0.5);
  const wav = encodePcmWav(decoded);
  assert.equal(wav.type, "audio/wav");
  assert.equal(wav.size, 52);
  assert.equal(new TextDecoder().decode(await wav.slice(0, 4).arrayBuffer()), "RIFF");
});
