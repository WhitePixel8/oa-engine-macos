import assert from "node:assert/strict";
import test from "node:test";

test("audio worker downsamples decoded channels and returns requested results", async () => {
  const previousSelf = globalThis.self;
  let onMessage;
  const responses = [];
  globalThis.self = {
    addEventListener(type, listener) {
      if (type === "message") onMessage = listener;
    },
    postMessage(message, transfers = []) {
      responses.push({ message, transfers });
    }
  };

  try {
    await import("../src/audio-analysis.worker.js?worker-test");
    await onMessage({
      data: {
        id: 17,
        kind: "audio-buffer",
        channels: [Float32Array.from([0, 1, 0, -1, 0, 1, 0, -1])],
        sampleRate: 4,
        sourceLength: 8,
        targetRate: 2,
        duration: 2,
        tasks: ["energy", "waveform", "fingerprint"]
      }
    });

    const { message, transfers } = responses.at(-1);
    assert.equal(message.id, 17);
    assert.equal(message.result.samples.length, 4);
    assert.equal(message.result.waveform.length, 128);
    assert.match(message.result.fingerprint, /^[0-9a-f]{64}$/);
    assert.equal(message.result.energy.label, "unknown"); // 4 samples are too short to measure energy
    assert.equal(transfers[0], message.result.samples.buffer);
    assert.ok(responses.some((response) => response.message.progress?.progress === 0));
  } finally {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  }
});
