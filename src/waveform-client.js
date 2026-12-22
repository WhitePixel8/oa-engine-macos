// Desktop shell: the server reads the file from disk by its import token, so nothing is uploaded and no blob is read back.
export async function requestDesktopWaveform(token, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl("/api/desktop/waveform", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(payload.waveform) || !payload.waveform.length) {
    throw new Error(payload.error || "Не удалось построить волну по файлу на диске.");
  }
  return { waveform: payload.waveform, waveformBands: [], duration: Number(payload.duration) || 0 };
}

export async function requestWaveformPeaks(file, fetchImpl = globalThis.fetch) {
  const extension = String(file?.name || "").match(/\.([^.\\/]+)$/)?.[1]?.toLowerCase();
  if (!extension) throw new Error("Не удалось определить формат аудиофайла для волны.");

  const response = await fetchImpl("/api/audio/waveform", {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-Audio-Extension": extension
    },
    body: file
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "Не удалось построить волну локально.");
  if (!Array.isArray(payload.waveform) || !payload.waveform.length) {
    throw new Error("Локальный генератор вернул пустую волну.");
  }

  return {
    waveform: payload.waveform,
    waveformBands: [],
    duration: Number(payload.duration) || 0
  };
}
