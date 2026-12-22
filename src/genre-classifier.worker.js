// Trains the personal genre classifier off the main thread: 250 passes over thousands of labels plus the exam took seconds and froze the
// window at start-up and after a genre database was imported.
import { examGenreClassifier, trainGenreClassifier } from "./genre-classifier.js";

self.onmessage = ({ data }) => {
  const { id, examples } = data;
  try {
    self.postMessage({ id, model: trainGenreClassifier(examples, { epochs: 250 }), exam: examGenreClassifier(examples) });
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
