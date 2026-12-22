export function createAnalysisAbortError(message = "Анализ остановлен.") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function throwIfAnalysisAborted(signal) {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  throw reason?.name === "AbortError" ? reason : createAnalysisAbortError();
}

export function isAnalysisAbortError(error, signal) {
  return Boolean(signal?.aborted || error?.name === "AbortError");
}

export function waitForAnalysisOrAbort(promise, signal) {
  if (!signal) return promise;
  try {
    throwIfAnalysisAborted(signal);
  } catch (error) {
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      try {
        throwIfAnalysisAborted(signal);
      } catch (error) {
        reject(error);
      }
    };

    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      }
    );
  });
}
