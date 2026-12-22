import assert from "node:assert/strict";
import test from "node:test";
import { classifyAudioSamplesInWorker, configureGenreComputeMode } from "../src/genre-analysis-pool.js";

test("genre inference keeps one persistent model worker even when more workers are requested", async () => {
  const previousWorker = globalThis.Worker;
  class FakeWorker {
    static active = 0;
    static maximumActive = 0;
    static messages = [];
    static instances = [];

    constructor() {
      this.listeners = new Map();
      this.terminated = false;
      FakeWorker.instances.push(this);
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(message) {
      FakeWorker.messages.push(message);
      if (message.samples[0] === .9) return;
      FakeWorker.active += 1;
      FakeWorker.maximumActive = Math.max(FakeWorker.maximumActive, FakeWorker.active);
      setTimeout(() => {
        FakeWorker.active -= 1;
        if (!this.terminated) this.listeners.get("message")?.({ data: { id: message.id, result: { executionProvider: "wasm" } } });
      }, 10);
    }

    terminate() {
      this.terminated = true;
    }
  }

  globalThis.Worker = FakeWorker;
  configureGenreComputeMode("cpu", 2, 4);
  try {
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => (
      classifyAudioSamplesInWorker(Float32Array.from([.1 + index / 10, .2]), 11025)
    )));
    assert.equal(FakeWorker.maximumActive, 1);
    assert.equal(FakeWorker.messages.length, 6);
    assert.equal(FakeWorker.instances.length, 1);
    assert.equal(FakeWorker.messages[0].mode, "cpu");
    assert.equal(FakeWorker.messages[0].threads, 2);
    assert.equal(results.length, 6);
    assert.equal(results[0].executionProvider, "wasm");
    configureGenreComputeMode("cpu", 4, 1);
    assert.equal(FakeWorker.instances.filter((worker) => worker.terminated).length, 0);

    const controller = new AbortController();
    configureGenreComputeMode("gpu", 6, 1);
    const pending = classifyAudioSamplesInWorker(Float32Array.from([.9, .8]), 11025, null, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(FakeWorker.instances.at(-1).terminated, true);
  } finally {
    configureGenreComputeMode("auto", 1, 1);
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
  }
});
