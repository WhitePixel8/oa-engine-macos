import assert from "node:assert/strict";
import test from "node:test";
import { downmixChannelsAndResample } from "../src/audio-analysis.js";
import { analyzeAudioMeasurements } from "../src/audio-measurements.js";
import { configureAudioAnalysisWorkers, runAudioBufferMeasurements } from "../src/audio-analysis-pool.js";

test("audio analysis pool processes buffers concurrently and reports DSP progress", async () => {
  const previousWorker = globalThis.Worker;
  class FakeWorker {
    static active = 0;
    static maximumActive = 0;

    constructor() {
      this.listeners = new Map();
      this.terminated = false;
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(message) {
      FakeWorker.active += 1;
      FakeWorker.maximumActive = Math.max(FakeWorker.maximumActive, FakeWorker.active);
      setTimeout(() => {
        let response = null;
        try {
          if (this.terminated) return;
          const channels = ["audio-buffer", "prepare-audio-buffer"].includes(message.kind) ? message.channels : null;
          const samples = channels
            ? downmixChannelsAndResample(channels, message.sampleRate, message.sourceLength, message.targetRate)
            : message.samplesBuffer ? new Float32Array(message.samplesBuffer) : message.samples;
          if (message.kind === "prepare-audio-buffer") {
            response = { id: message.id, prepared: { samples, sampleRate: message.targetRate, duration: message.duration } };
          } else {
            const sampleRate = channels ? message.targetRate : message.sampleRate;
            const result = analyzeAudioMeasurements(samples, sampleRate, message.tasks, (progress) => {
              this.listeners.get("message")?.({ data: { id: message.id, progress } });
            });
            const output = channels
              ? { ...result, samples, sampleRate, duration: message.duration }
              : result;
            response = { id: message.id, result: output };
          }
        } finally {
          FakeWorker.active -= 1;
        }
        if (!this.terminated && response) this.listeners.get("message")?.({ data: response });
      }, 8);
    }

    terminate() {
      this.terminated = true;
    }
  }

  globalThis.Worker = FakeWorker;
  configureAudioAnalysisWorkers(2);
  try {
    const progress = [];
    const makeBuffer = (offset) => ({
      sampleRate: 8,
      length: 16,
      duration: 2,
      numberOfChannels: 1,
      getChannelData: () => Float32Array.from({ length: 16 }, (_, index) => Math.sin(index + offset))
    });
    const results = await Promise.all(Array.from({ length: 4 }, (_, index) => (
      runAudioBufferMeasurements(makeBuffer(index), 4, ["energy", "waveform"], (event) => progress.push(event))
    )));

    assert.equal(FakeWorker.maximumActive, 2);
    assert.equal(results.length, 4);
    assert.equal(results[0].samples.length, 8);
    assert.equal(results[0].waveform.length, 128);
    assert.ok(progress.some((event) => event.progress === 100));
  } finally {
    configureAudioAnalysisWorkers(1);
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
  }
});

test("audio DSP rejects when workers are unavailable instead of blocking the UI thread", async () => {
  const previousWorker = globalThis.Worker;
  globalThis.Worker = undefined;
  configureAudioAnalysisWorkers(3);
  try {
    await assert.rejects(
      runAudioBufferMeasurements({
        sampleRate: 8,
        length: 16,
        duration: 2,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(16)
      }, 4, ["energy"]),
      /Web Workers/
    );
  } finally {
    configureAudioAnalysisWorkers(1);
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
  }
});

test("aborting an active DSP job terminates its worker and rejects immediately", async () => {
  const previousWorker = globalThis.Worker;
  class StalledWorker {
    static instance;

    constructor() {
      this.listeners = new Map();
      this.terminated = false;
      StalledWorker.instance = this;
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage() {}

    terminate() {
      this.terminated = true;
    }
  }

  globalThis.Worker = StalledWorker;
  configureAudioAnalysisWorkers(1);
  const controller = new AbortController();
  try {
    const pending = runAudioBufferMeasurements({
      sampleRate: 8,
      length: 16,
      duration: 2,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(16)
    }, 4, ["energy"], null, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(StalledWorker.instance.terminated, true);
  } finally {
    configureAudioAnalysisWorkers(1);
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
  }
});

test("one decoded track fans independent DSP stages across available workers using shared samples", async () => {
  const previousWorker = globalThis.Worker;
  const previousIsolation = globalThis.crossOriginIsolated;
  class ParallelWorker {
    static active = 0;
    static maximumActive = 0;

    constructor() {
      this.listeners = new Map();
      this.terminated = false;
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(message) {
      ParallelWorker.active += 1;
      ParallelWorker.maximumActive = Math.max(ParallelWorker.maximumActive, ParallelWorker.active);
      setTimeout(() => {
        try {
          if (this.terminated) return;
          if (message.kind === "prepare-audio-buffer") {
            const samples = downmixChannelsAndResample(message.channels, message.sampleRate, message.sourceLength, message.targetRate);
            this.listeners.get("message")?.({ data: {
              id: message.id,
              prepared: { samples, sampleRate: message.targetRate, duration: message.duration }
            } });
            return;
          }
          assert.ok(message.samplesBuffer instanceof SharedArrayBuffer);
          const samples = new Float32Array(message.samplesBuffer);
          const result = analyzeAudioMeasurements(samples, message.sampleRate, message.tasks);
          this.listeners.get("message")?.({ data: { id: message.id, result } });
        } finally {
          ParallelWorker.active -= 1;
        }
      }, 10);
    }

    terminate() {
      this.terminated = true;
    }
  }

  globalThis.Worker = ParallelWorker;
  Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: true });
  configureAudioAnalysisWorkers(3);
  try {
    const result = await runAudioBufferMeasurements({
      sampleRate: 11025,
      length: 33075,
      duration: 3,
      numberOfChannels: 1,
      getChannelData: () => Float32Array.from({ length: 33075 }, (_, index) => Math.sin(index * .03))
    }, 11025, ["bpm", "key", "energy", "waveform"]);

    assert.equal(ParallelWorker.maximumActive, 3);
    assert.equal(result.samples.length, 33075);
    assert.equal(result.waveform.length, 128);
    assert.equal(typeof result.energy.value, "number");
  } finally {
    configureAudioAnalysisWorkers(1);
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
    if (previousIsolation === undefined) delete globalThis.crossOriginIsolated;
    else Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: previousIsolation });
  }
});

test("aborting a parallel DSP stage terminates all workers and settles sibling jobs", async () => {
  const previousWorker = globalThis.Worker;
  const previousIsolation = globalThis.crossOriginIsolated;
  const workers = [];
  class CancellableWorker {
    constructor() {
      this.listeners = new Map();
      this.terminated = false;
      this.kind = "";
      workers.push(this);
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(message) {
      this.kind = message.kind;
      if (message.kind !== "prepare-audio-buffer") return;
      const samples = downmixChannelsAndResample(message.channels, message.sampleRate, message.sourceLength, message.targetRate);
      setTimeout(() => {
        if (!this.terminated) this.listeners.get("message")?.({ data: {
          id: message.id,
          prepared: { samples, sampleRate: message.targetRate, duration: message.duration }
        } });
      }, 0);
    }

    terminate() {
      this.terminated = true;
    }
  }

  globalThis.Worker = CancellableWorker;
  Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: true });
  configureAudioAnalysisWorkers(3);
  const controller = new AbortController();
  try {
    const pending = runAudioBufferMeasurements({
      sampleRate: 11025,
      length: 22050,
      duration: 2,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(22050)
    }, 11025, ["bpm", "key", "energy"], null, controller.signal);
    for (let attempt = 0; attempt < 100 && workers.filter((worker) => worker.kind === "prepared-audio").length < 3; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.equal(workers.filter((worker) => worker.kind === "prepared-audio").length, 3);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(workers.filter((worker) => worker.kind === "prepared-audio" && worker.terminated).length, 3);
  } finally {
    controller.abort();
    configureAudioAnalysisWorkers(1);
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
    if (previousIsolation === undefined) delete globalThis.crossOriginIsolated;
    else Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: previousIsolation });
  }
});
