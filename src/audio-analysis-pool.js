import { downmixChannelsAndResample } from "./audio-analysis.js";
import { analyzeAudioMeasurements } from "./audio-measurements.js";
import { createAnalysisAbortError } from "./analysis-abort.js";

let maximumWorkers = 1;
const MAX_WORKERS = 256;
let nextJobId = 1;
let workers = [];
let pendingJobs = [];
let workerCreationFailed = false;

function rejectPendingJobs(error) {
  for (const job of pendingJobs.splice(0)) settleJob(job, "reject", error);
}

function settleJob(job, method, value) {
  if (!job || job.settled) return;
  job.settled = true;
  job.signal?.removeEventListener("abort", job.abortListener);
  job[method](value);
}

function abortJob(job) {
  const queuedIndex = pendingJobs.indexOf(job);
  if (queuedIndex >= 0) pendingJobs.splice(queuedIndex, 1);
  const activeWorker = workers.find((candidate) => candidate.currentJob === job);
  if (activeWorker) {
    activeWorker.currentJob = null;
    workers.splice(workers.indexOf(activeWorker), 1);
    activeWorker.terminate();
  }
  settleJob(job, "reject", job.signal?.reason?.name === "AbortError"
    ? job.signal.reason
    : createAnalysisAbortError());
  dispatchJobs();
}

function removeWorker(worker, error) {
  const index = workers.indexOf(worker);
  if (index >= 0) workers.splice(index, 1);
  const job = worker.currentJob;
  worker.currentJob = null;
  worker.terminate();
  if (job) settleJob(job, "reject", error || new Error("Рабочий поток аудиоанализа завершился."));
  if (workers.length === 0 && error) {
    workerCreationFailed = true;
    rejectPendingJobs(error);
  }
  dispatchJobs();
}

function createWorker() {
  const worker = new Worker(new URL("./audio-analysis.worker.js", import.meta.url), { type: "module" });
  worker.currentJob = null;
  worker.addEventListener("message", (event) => {
    const response = event.data || {};
    const job = worker.currentJob;
    if (!job || response.id !== job.id) return;
    if (response.progress) {
      try {
        job.onProgress?.(response.progress);
      } catch {
        return;
      }
      return;
    }
    worker.currentJob = null;
    if (response.prepared) settleJob(job, "resolve", response.prepared);
    else if (response.error) settleJob(job, "reject", new Error(response.error));
    else settleJob(job, "resolve", response.result);
    dispatchJobs();
  });
  worker.addEventListener("error", (event) => removeWorker(worker, new Error(event.message || "Рабочий поток аудиоанализа завершился с ошибкой.")));
  workers.push(worker);
  return worker;
}

function makeWorkerPayload(job) {
  const payload = job.payload;
  if (["audio-buffer", "prepare-audio-buffer"].includes(payload.kind)) {
    const channels = Array.from({ length: payload.audioBuffer.numberOfChannels }, (_, index) => payload.audioBuffer.getChannelData(index).slice());
    const { audioBuffer, ...workerPayload } = payload;
    return { payload: { ...workerPayload, channels }, transfers: channels.map((channel) => channel.buffer) };
  }
  if (payload.kind === "prepared-audio" && payload.sharedSamples) {
    const { samples, ...workerPayload } = payload;
    return { payload: { ...workerPayload, samplesBuffer: samples.buffer }, transfers: [] };
  }
  const samples = payload.samples.slice();
  return { payload: { ...payload, samples }, transfers: [samples.buffer] };
}

function dispatchJobs() {
  while (pendingJobs.length) {
    if (pendingJobs[0].signal?.aborted) {
      const abortedJob = pendingJobs.shift();
      settleJob(abortedJob, "reject", abortedJob.signal.reason?.name === "AbortError"
        ? abortedJob.signal.reason
        : createAnalysisAbortError());
      continue;
    }
    if (workerCreationFailed || typeof Worker !== "function") {
      rejectPendingJobs(new Error("Для локального анализа требуется поддержка Web Workers. Обнови браузер или перезапусти приложение."));
      return;
    }
    let worker = workers.find((candidate) => !candidate.currentJob);
    if (!worker && workers.length < maximumWorkers) {
      try {
        worker = createWorker();
      } catch (error) {
        workerCreationFailed = true;
        rejectPendingJobs(new Error("Не удалось запустить рабочий поток аудиоанализа: " + error.message));
        return;
      }
    }
    if (!worker) return;
    const job = pendingJobs.shift();
    worker.currentJob = job;
    try {
      const { payload, transfers } = makeWorkerPayload(job);
      worker.postMessage({ id: job.id, ...payload }, transfers);
    } catch (error) {
      removeWorker(worker, error);
    }
  }
}

export function configureAudioAnalysisWorkers(count) {
  const nextWorkerCount = Math.max(1, Math.min(MAX_WORKERS, Number.parseInt(count, 10) || 1));
  if (nextWorkerCount === maximumWorkers) return;
  maximumWorkers = nextWorkerCount;
  workerCreationFailed = false;
  const interruptedJobs = [];
  for (const worker of workers) {
    if (worker.currentJob) interruptedJobs.push(worker.currentJob);
    worker.currentJob = null;
    worker.terminate();
  }
  workers = [];
  pendingJobs = [...interruptedJobs, ...pendingJobs];
  dispatchJobs();
}

function enqueueJob(payload, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const job = { id: nextJobId++, payload, onProgress, resolve, reject, signal, settled: false };
    job.abortListener = () => abortJob(job);
    if (signal?.aborted) {
      settleJob(job, "reject", signal.reason?.name === "AbortError" ? signal.reason : createAnalysisAbortError());
      return;
    }
    signal?.addEventListener("abort", job.abortListener, { once: true });
    pendingJobs.push(job);
    dispatchJobs();
  });
}

function canShareSamples() {
  return Boolean(globalThis.crossOriginIsolated && typeof SharedArrayBuffer === "function");
}

function measurementTaskGroups(tasks, shared) {
  if (!shared) return [tasks];
  const groups = [];
  for (const task of ["bpm", "key"]) {
    if (tasks.includes(task)) groups.push([task]);
  }
  const remaining = tasks.filter((task) => !["bpm", "key"].includes(task));
  if (remaining.length) groups.push(remaining);
  return groups.length > 1 ? groups : [tasks];
}

export async function runAudioBufferMeasurements(audioBuffer, targetRate, tasks, onProgress = null, signal = null, onSamplesPrepared = null) {
  if (!audioBuffer?.numberOfChannels || !audioBuffer.length) {
    throw new TypeError("Нужен декодированный аудиотрек.");
  }
  const prepared = await enqueueJob({
    kind: "prepare-audio-buffer",
    sampleRate: audioBuffer.sampleRate,
    sourceLength: audioBuffer.length,
    targetRate,
    duration: audioBuffer.duration,
    audioBuffer
  }, null, signal);
  let samples = prepared.samples;
  const sharedSamples = canShareSamples();
  if (sharedSamples) {
    const sharedBuffer = new SharedArrayBuffer(samples.byteLength);
    new Float32Array(sharedBuffer).set(samples);
    samples = new Float32Array(sharedBuffer);
  }
  const groups = measurementTaskGroups(tasks, sharedSamples);
  const stageController = new AbortController();
  const forwardAbort = () => stageController.abort(signal.reason || createAnalysisAbortError());
  if (signal?.aborted) forwardAbort();
  else signal?.addEventListener("abort", forwardAbort, { once: true });
  const jobs = groups.map((group) => enqueueJob({
    kind: "prepared-audio",
    samples,
    sharedSamples,
    sampleRate: prepared.sampleRate,
    tasks: group
  }, onProgress, stageController.signal));
  const fingerprintIndex = groups.findIndex((group) => group.includes("fingerprint"));
  if (fingerprintIndex < 0) {
    onSamplesPrepared?.({ samples, sampleRate: prepared.sampleRate, duration: prepared.duration, fingerprint: "" });
  } else {
    jobs[fingerprintIndex].then((result) => {
      onSamplesPrepared?.({
        samples,
        sampleRate: prepared.sampleRate,
        duration: prepared.duration,
        fingerprint: result.fingerprint || ""
      });
    }).catch(() => {});
  }
  try {
    let results;
    try {
      results = await Promise.all(jobs);
    } catch (error) {
      stageController.abort(createAnalysisAbortError());
      await Promise.allSettled(jobs);
      throw error;
    }
    return Object.assign({}, ...results, {
      samples,
      sampleRate: prepared.sampleRate,
      duration: prepared.duration
    });
  } finally {
    signal?.removeEventListener("abort", forwardAbort);
  }
}
