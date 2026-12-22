import { downmixChannelsAndResample } from "./audio-analysis.js";
import { analyzeAudioMeasurements } from "./audio-measurements.js";
import { createAudioFingerprint } from "./genre-learning.js";

self.addEventListener("message", async (event) => {
  const { id, kind, samples, samplesBuffer, sampleRate, sourceLength, targetRate, duration, channels, tasks } = event.data || {};
  try {
    const analysisSamples = ["audio-buffer", "prepare-audio-buffer"].includes(kind)
      ? downmixChannelsAndResample(channels, sampleRate, sourceLength, targetRate)
      : samplesBuffer ? new Float32Array(samplesBuffer) : samples;
    const analysisRate = ["audio-buffer", "prepare-audio-buffer"].includes(kind) ? targetRate : sampleRate;
    if (kind === "prepare-audio-buffer") {
      self.postMessage({ id, prepared: { samples: analysisSamples, sampleRate: analysisRate, duration } }, [analysisSamples.buffer]);
      return;
    }
    const result = analyzeAudioMeasurements(analysisSamples, analysisRate, tasks, (progress) => {
      self.postMessage({ id, progress });
    });
    if (tasks.includes("fingerprint")) result.fingerprint = await createAudioFingerprint(analysisSamples, analysisRate);
    if (kind === "audio-buffer") {
      self.postMessage({ id, result: { ...result, samples: analysisSamples, sampleRate: analysisRate, duration } }, [analysisSamples.buffer]);
    } else self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error.message || "Не удалось вычислить аудиопризнаки." });
  }
});
