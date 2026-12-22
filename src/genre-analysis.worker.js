import { classifyAudioSamples, configureGenreComputeMode, resetGenreModelForRetry } from "./genre-model.js";

self.addEventListener("message", async (event) => {
  const { id, type, samples, sampleRate, mode, threads } = event.data || {};
  if (type === "reset") {
    resetGenreModelForRetry();
    return;
  }
  if (type !== "analyze") return;
  configureGenreComputeMode(mode, threads);
  try {
    const result = await classifyAudioSamples(samples, sampleRate, (progress) => {
      self.postMessage({ id, progress });
    });
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error.message || "Не удалось определить жанр в рабочем потоке." });
  }
});
