const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/i;
const pendingGenreAnalyses = new Map();

export function createGenreAnalysisCacheId(fingerprint, modelVersion) {
  if (!FINGERPRINT_PATTERN.test(String(fingerprint ?? "")) || !String(modelVersion ?? "").trim()) return "";
  return "genre:" + encodeURIComponent(modelVersion) + ":" + fingerprint.toLowerCase();
}

function isReusableGenreResult(result) {
  return Boolean(result && Array.isArray(result.top) && result.top[0]?.genre
    && result.profile && typeof result.profile === "object" && !Array.isArray(result.profile));
}

export function isValidGenreAnalysisCacheEntry(entry, fingerprint, modelVersion) {
  return Boolean(entry?.kind === "genre-analysis"
    && entry.fingerprint === fingerprint
    && entry.modelVersion === modelVersion
    && isReusableGenreResult(entry.result));
}

export async function getOrComputeGenreAnalysis({ fingerprint, modelVersion, read, write, compute }) {
  const id = createGenreAnalysisCacheId(fingerprint, modelVersion);
  if (!id) return { result: await compute(), cacheHit: false };

  try {
    const cached = await read(id);
    if (isValidGenreAnalysisCacheEntry(cached, fingerprint, modelVersion)) {
      return { result: cached.result, cacheHit: true };
    }
  } catch {
  }

  const pending = pendingGenreAnalyses.get(id);
  if (pending) return { result: await pending, cacheHit: true };

  const computation = (async () => {
    const result = await compute();
    if (isReusableGenreResult(result)) {
      const cachedResult = { ...result };
      delete cachedResult.learningMatch;
      delete cachedResult.cacheHit;
      try {
        await write({ id, kind: "genre-analysis", fingerprint, modelVersion, result: cachedResult });
      } catch {
      }
    }
    return result;
  })();
  pendingGenreAnalyses.set(id, computation);
  try {
    return { result: await computation, cacheHit: false };
  } finally {
    if (pendingGenreAnalyses.get(id) === computation) pendingGenreAnalyses.delete(id);
  }
}
