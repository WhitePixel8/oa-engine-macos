const MAX_FILE_ATTEMPTS = 4;
const MAX_SINGLE_RESPONSE_BYTES = 8 * 1024 * 1024;
const TRANSFER_CHUNK_BYTES = 4 * 1024 * 1024;

function delay(milliseconds) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, milliseconds));
}

async function transferBlob(requestBody, expectedStatus, expectedSize, fetchImpl, wait, rangeLabel = "", expectedContentRange = "") {
  let lastError = null;
  for (let attempt = 0; attempt < MAX_FILE_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl("/api/desktop/import-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestBody
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        const error = new Error(payload.error || "Локальный сервер ответил HTTP " + response.status + ".");
        error.retryable = response.status >= 500 || response.status === 408 || response.status === 429;
        throw error;
      }
      if (response.status !== expectedStatus) {
        const error = new Error("Локальный сервер вернул неожиданный ответ при передаче аудиофайла.");
        error.retryable = response.status >= 500;
        throw error;
      }
      if (expectedContentRange && response.headers?.get("Content-Range") !== expectedContentRange) {
        const error = new Error("Локальный сервер вернул неверный диапазон аудиофайла.");
        error.retryable = true;
        throw error;
      }

      const contents = await response.blob();
      if (contents.size !== expectedSize) {
        const error = new Error("Получен неполный аудиофайл: ожидалось " + expectedSize + ", получено " + contents.size + " байт.");
        error.retryable = true;
        throw error;
      }
      return contents;
    } catch (error) {
      lastError = error;
      if (error.retryable === false || attempt === MAX_FILE_ATTEMPTS - 1) break;
      await wait(250 * (attempt + 1));
    }
  }

  const prefix = rangeLabel ? "Передача диапазона " + rangeLabel : "Передача файла";
  throw new Error(prefix + " прервалась после " + MAX_FILE_ATTEMPTS + " попыток: " + (lastError?.message || "ошибка чтения"));
}

// Only the beginning of a file (its header): enough to read the format of a WAV / AIFF / FLAC without transferring the whole thing.
export async function fetchDesktopAudioPrefix(entry, bytes, { fetchImpl = globalThis.fetch, FileConstructor = globalThis.File, wait = delay } = {}) {
  const fileSize = Number(entry?.size);
  if (!entry?.token || !Number.isSafeInteger(fileSize) || fileSize <= 0) throw new Error("Некорректные данные выбранного аудиофайла.");
  const end = Math.min(fileSize, bytes) - 1;
  const part = await transferBlob(JSON.stringify({ token: entry.token, start: 0, end }), 206, end + 1, fetchImpl, wait, "0–" + end, "bytes 0-" + end + "/" + fileSize);
  return new FileConstructor([part], entry.name, { type: entry.type || "application/octet-stream" });
}

// A stand-in for the file that reads only the ranges asked for: enough for readMp3Tags (it reads just the ID3 header and tag), so adding a
// track from disk never transfers the whole audio.
export function desktopAudioTagSource(entry, options) {
  return {
    name: entry.name, size: Number(entry.size), type: entry.type || "application/octet-stream", lastModified: Number(entry.lastModified) || 0,
    slice: (start, end) => ({ arrayBuffer: async () => (await fetchDesktopAudioPrefix(entry, end, options)).slice(start, end).arrayBuffer() })
  };
}

export async function fetchDesktopAudioFile(entry, {
  fetchImpl = globalThis.fetch,
  FileConstructor = globalThis.File,
  wait = delay
} = {}) {
  const fileSize = Number(entry?.size);
  if (!entry?.token || !Number.isSafeInteger(fileSize) || fileSize <= 0) {
    throw new Error("Некорректные данные выбранного аудиофайла.");
  }
  if (typeof FileConstructor !== "function") throw new Error("Среда приложения не поддерживает создание локального аудиофайла.");

  let parts;
  if (fileSize <= MAX_SINGLE_RESPONSE_BYTES) {
    parts = [await transferBlob(JSON.stringify({ token: entry.token }), 200, fileSize, fetchImpl, wait)];
  } else {
    parts = [];
    for (let start = 0; start < fileSize; start += TRANSFER_CHUNK_BYTES) {
      const end = Math.min(fileSize - 1, start + TRANSFER_CHUNK_BYTES - 1);
      const expectedContentRange = "bytes " + start + "-" + end + "/" + fileSize;
      parts.push(await transferBlob(
        JSON.stringify({ token: entry.token, start, end }),
        206,
        end - start + 1,
        fetchImpl,
        wait,
        start + "–" + end,
        expectedContentRange
      ));
    }
  }

  const file = new FileConstructor(parts, entry.name, {
    type: entry.type || "application/octet-stream",
    lastModified: Number(entry.lastModified) || Date.now()
  });
  if (file.size !== fileSize) throw new Error("Собранный аудиофайл имеет неверный размер.");
  return file;
}
