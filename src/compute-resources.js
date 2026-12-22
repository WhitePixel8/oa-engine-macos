const MAX_COMPUTE_WORKERS = 256;

function positiveInteger(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function normalizeProcessorCounts(payload, fallbackLogicalProcessors = 1) {
  const fallback = positiveInteger(fallbackLogicalProcessors) || 1;
  const logicalProcessors = positiveInteger(payload?.logical_processors) || fallback;
  const reportedPhysicalCores = positiveInteger(payload?.physical_cores);
  const physicalCoresDetected = payload?.physical_cores_detected === true && reportedPhysicalCores !== null;
  const physicalCores = physicalCoresDetected
    ? Math.min(MAX_COMPUTE_WORKERS, reportedPhysicalCores)
    : 1;

  return { physicalCores, logicalProcessors, physicalCoresDetected };
}

export function processorThreadChoices(logicalProcessors) {
  const maximum = Math.max(1, Math.min(MAX_COMPUTE_WORKERS, positiveInteger(logicalProcessors) || 1));
  return Array.from({ length: maximum }, (_, index) => index + 1);
}

export function resolveWasmThreadCount(configuredThreads, crossOriginIsolated) {
  const requested = positiveInteger(configuredThreads) || 1;
  return crossOriginIsolated ? requested : 1;
}
