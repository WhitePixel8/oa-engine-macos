const MAX_COMPUTE_WORKERS = 256;
const MAX_TRACKS = 16;
const MAX_WAVEFORM_WORKERS = 3;

export function resolveComputeWorkerCount(value, available = 1) {
  const maximum = Math.max(1, Math.min(MAX_COMPUTE_WORKERS, Number.parseInt(available, 10) || 1));
  if (value === "auto" || value === "") return maximum;
  return Math.max(1, Math.min(maximum, Number.parseInt(value, 10) || 1));
}

export function resolveTrackConcurrency(value, available = 1, queueLength = available, beatGrid = false) {
  const maximumTracks = Math.max(1, Math.min(MAX_TRACKS, Number.parseInt(available, 10) || 1));
  // On 8-core Apple Silicon the beat model finishes sooner with two 4-thread jobs.
  const autoLimit = beatGrid && maximumTracks === 8 ? 2 : 4;
  const workerCount = value === "auto" || value === ""
    ? Math.min(autoLimit, maximumTracks)
    : Math.max(1, Math.min(maximumTracks, Number.parseInt(value, 10) || 1));
  if (!Number.isFinite(Number(queueLength))) return workerCount;
  return Math.min(workerCount, Math.max(1, Number.parseInt(queueLength, 10) || 1));
}

export function resolveGenreWorkerCount(trackCount, cpuBudget, deviceMemoryGiB = null) {
  void trackCount;
  void cpuBudget;
  void deviceMemoryGiB;
  return 1;
}

export function resolveWaveformConcurrency(cpuBudget, queueLength = Infinity) {
  const cores = Math.max(1, Number.parseInt(cpuBudget, 10) || 1);
  const queued = Number.isFinite(Number(queueLength))
    ? Math.max(0, Number.parseInt(queueLength, 10) || 0)
    : MAX_WAVEFORM_WORKERS;
  if (!queued) return 0;
  return Math.min(MAX_WAVEFORM_WORKERS, Math.max(1, Math.floor(cores / 4)), queued);
}

export function hasConcurrencyCapacity(activeJobs, concurrency) {
  const active = Math.max(0, Number.parseInt(activeJobs, 10) || 0);
  const maximum = Math.max(1, Number.parseInt(concurrency, 10) || 1);
  return active < maximum;
}

export function distributeComputeWorkers(totalWorkers, activeJobs, jobIndex) {
  const total = Math.max(1, Math.min(MAX_COMPUTE_WORKERS, Number.parseInt(totalWorkers, 10) || 1));
  const count = Math.max(1, Number.parseInt(activeJobs, 10) || 1);
  const index = Math.max(0, Math.min(count - 1, Number.parseInt(jobIndex, 10) || 0));
  return Math.max(1, Math.floor(total / count) + (index < total % count ? 1 : 0));
}

export async function runConcurrentQueue(items, concurrency, processItem, signal) {
  let nextIndex = 0;
  const worker = async () => {
    while (!signal?.aborted) {
      const index = nextIndex++;
      if (index >= items.length) return;
      await processItem(items[index], index);
    }
  };

  await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, concurrency)) }, worker));
}
