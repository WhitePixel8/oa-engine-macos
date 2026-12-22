export function progressForTask(taskIndex, taskCount, fraction, ceiling = 95) {
  const count = Math.max(1, Number.parseInt(taskCount, 10) || 1);
  const index = Math.max(0, Math.min(count - 1, Number.parseInt(taskIndex, 10) || 0));
  const stage = Math.max(0, Math.min(1, Number(fraction) || 0));
  const maximum = Math.max(0, Math.min(99, Number(ceiling) || 0));
  return Math.round(((index + stage) / count) * maximum);
}

export function monotonicProgress(previous, value, state = "active") {
  const normalized = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  if (!["active", "error"].includes(state) || !["active", "error", "cancelled"].includes(previous?.state)) return normalized;
  return Math.max(normalized, Math.max(0, Math.min(100, Number(previous.value) || 0)));
}
