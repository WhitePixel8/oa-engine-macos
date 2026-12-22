export function waveformSeekRatio(clientX, bounds) {
  const width = Number(bounds?.width) || 0;
  if (width <= 0 || !Number.isFinite(Number(clientX))) return 0;
  const left = Number(bounds.left) || 0;
  return Math.max(0, Math.min(1, (Number(clientX) - left) / width));
}
