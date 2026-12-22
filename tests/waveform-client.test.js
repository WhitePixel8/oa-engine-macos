import test from "node:test";
import assert from "node:assert/strict";
import { requestWaveformPeaks } from "../src/waveform-client.js";

test("waveform client requests local peaks from the BBC waveform endpoint", async () => {
  const file = { name: "mix.FLAC", type: "audio/flac" };
  let request;
  const result = await requestWaveformPeaks(file, async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ waveform: [0.2, 0.9], duration: 126 }) };
  });

  assert.equal(request.url, "/api/audio/waveform");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers["X-Audio-Extension"], "flac");
  assert.equal(request.options.headers["Content-Type"], "audio/flac");
  assert.equal(request.options.body, file);
  assert.deepEqual(result, { waveform: [0.2, 0.9], waveformBands: [], duration: 126 });
});

test("waveform client surfaces endpoint errors for fallback handling", async () => {
  await assert.rejects(
    requestWaveformPeaks({ name: "mix.wav" }, async () => ({
      ok: false,
      json: async () => ({ error: "BBC tool unavailable" })
    })),
    /BBC tool unavailable/
  );
});

test("waveform client rejects malformed successful responses", async () => {
  await assert.rejects(
    requestWaveformPeaks({ name: "mix.wav" }, async () => ({
      ok: true,
      json: async () => ({ waveform: [] })
    })),
    /пустую волну/
  );
});
