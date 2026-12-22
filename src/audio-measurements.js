import { estimateEnergy, estimateKey, estimateTempo, makeFrequencyWaveform } from "./audio-analysis.js";

function makeAmplitudeWaveform(samples, columns = 128) {
  if (!samples?.length) return [];
  const waveform = new Array(columns);
  for (let column = 0; column < columns; column += 1) {
    const start = Math.floor(column * samples.length / columns);
    const end = Math.max(start + 1, Math.floor((column + 1) * samples.length / columns));
    let peak = 0;
    for (let index = start; index < Math.min(samples.length, end); index += 1) peak = Math.max(peak, Math.abs(samples[index]));
    waveform[column] = Number(peak.toFixed(3));
  }
  return waveform;
}

export function analyzeAudioMeasurements(samples, sampleRate, tasks = [], onProgress = null) {
  const results = {};
  if (!samples?.length || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new TypeError("Недостаточно аудиоданных для локального анализа.");
  const metricTasks = tasks.filter((task) => ["bpm", "key", "energy"].includes(task));
  let completed = 0;
  for (const task of metricTasks) {
    onProgress?.({ task, completed, total: metricTasks.length, progress: completed / metricTasks.length * 100 });
    if (task === "bpm") results.bpm = estimateTempo(samples, sampleRate);
    else if (task === "key") results.key = estimateKey(samples, sampleRate);
    else results.energy = estimateEnergy(samples, sampleRate, results.bpm?.bpm);
    completed += 1;
    onProgress?.({ task, completed, total: metricTasks.length, progress: completed / metricTasks.length * 100 });
  }
  if (tasks.includes("waveform")) {
    results.waveform = makeAmplitudeWaveform(samples);
    results.waveformBands = makeFrequencyWaveform(samples, sampleRate);
  }
  return results;
}
