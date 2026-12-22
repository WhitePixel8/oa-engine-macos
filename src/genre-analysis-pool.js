import { createAnalysisAbortError } from "./analysis-abort.js";

let nextJobId = 1;
const MAX_WORKERS = 1;
const RECYCLE_AFTER_JOBS = 60;
let workers = [];
let pendingJobs = [];
let computeMode = "auto";
let computeThreads = 1;
let maximumWorkers = 1;

function rejectQueuedJobs(error) {
  for (const job of pendingJobs.splice(0)) settleJob(job, "reject", error);
}

function settleJob(job, method, value) {
  if (!job || job.settled) return;
  job.settled = true;
  job.signal?.removeEventListener("abort", job.abortListener);
  job[method](value);
}

function removeWorker(worker) {
  const index = workers.indexOf(worker);
  if (index >= 0) workers.splice(index, 1);
  worker.currentJob = null;
  worker.terminate();
}

function abortJob(job) {
  const queuedIndex = pendingJobs.indexOf(job);
  if (queuedIndex >= 0) pendingJobs.splice(queuedIndex, 1);
  const activeWorker = workers.find((candidate) => candidate.currentJob === job);
  if (activeWorker) removeWorker(activeWorker);
  settleJob(job, "reject", job.signal?.reason?.name === "AbortError"
    ? job.signal.reason
    : createAnalysisAbortError());
  dispatchJobs();
}

function handleWorkerFailure(failedWorker, error) {
  const job = failedWorker.currentJob;
  removeWorker(failedWorker);
  if (job) settleJob(job, "reject", error);
  if (!workers.length && pendingJobs.length) rejectQueuedJobs(error);
  else dispatchJobs();
}

function createWorker() {
  const createdWorker = new Worker(new URL("./genre-analysis.worker.js", import.meta.url), { type: "module" });
  createdWorker.currentJob = null;
  createdWorker.addEventListener("message", (event) => {
    const response = event.data || {};
    const job = createdWorker.currentJob;
    if (!job || response.id !== job.id) return;
    if (response.progress) {
      try {
        job.onProgress?.(response.progress);
      } catch {
        return;
      }
      return;
    }
    createdWorker.currentJob = null;
    if (response.error) settleJob(job, "reject", new Error(response.error));
    else settleJob(job, "resolve", response.result);
    // a fresh worker every few dozen tracks: ending the old one hands back all of its GPU (WebGPU) memory. One long-lived worker kept
    // growing over a 4 000-track scan until the WebView GPU process ran out of memory and the window went white.
    createdWorker.jobsDone = (createdWorker.jobsDone || 0) + 1;
    if (createdWorker.jobsDone >= RECYCLE_AFTER_JOBS) removeWorker(createdWorker);
    dispatchJobs();
  });
  createdWorker.addEventListener("error", (event) => {
    handleWorkerFailure(createdWorker, new Error(event.message || "Рабочий поток жанрового анализа завершился с ошибкой."));
  });
  workers.push(createdWorker);
  return createdWorker;
}

function trimWorkers() {
  while (workers.length > maximumWorkers) {
    const idleWorker = workers.find((candidate) => !candidate.currentJob);
    if (!idleWorker) return;
    removeWorker(idleWorker);
  }
}

function dispatchJobs() {
  trimWorkers();
  while (pendingJobs.length && workers.filter((candidate) => candidate.currentJob).length < maximumWorkers) {
    if (pendingJobs[0].signal?.aborted) {
      const abortedJob = pendingJobs.shift();
      settleJob(abortedJob, "reject", abortedJob.signal.reason?.name === "AbortError"
        ? abortedJob.signal.reason
        : createAnalysisAbortError());
      continue;
    }
    if (typeof Worker !== "function") {
      rejectQueuedJobs(new Error("Для локального определения жанра требуется поддержка Web Workers."));
      return;
    }
    let worker = workers.find((candidate) => !candidate.currentJob);
    if (!worker) {
      try {
        worker = createWorker();
      } catch (error) {
        if (!workers.length) rejectQueuedJobs(error);
        return;
      }
    }
    const job = pendingJobs.shift();
    const samples = job.samples.slice();
    worker.currentJob = job;
    try {
      worker.postMessage({
        id: job.id,
        type: "analyze",
        samples,
        sampleRate: job.sampleRate,
        mode: computeMode,
        threads: computeThreads
      }, [samples.buffer]);
    } catch (error) {
      removeWorker(worker);
      settleJob(job, "reject", error);
    }
  }
}

export function configureGenreComputeMode(mode, threads = computeThreads, workerCount = maximumWorkers) {
  computeMode = ["auto", "gpu", "cpu"].includes(mode) ? mode : "auto";
  computeThreads = Math.max(1, Math.min(256, Number.parseInt(threads, 10) || 1));
  maximumWorkers = Math.max(1, Math.min(MAX_WORKERS, Number.parseInt(workerCount, 10) || 1));
  dispatchJobs();
}

export function classifyAudioSamplesInWorker(samples, sampleRate, onProgress = null, signal = null) {
  if (!samples?.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return Promise.reject(new TypeError("Для определения жанра нужны корректные аудиоданные."));
  }
  return new Promise((resolve, reject) => {
    const job = { id: nextJobId++, samples, sampleRate, onProgress, resolve, reject, signal, settled: false };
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
