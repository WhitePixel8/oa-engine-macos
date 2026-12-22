// Bitrate / authenticity scan of a track (server: analysis/spectrum.py). This file holds the pure helpers (labels, verdict text, sorting values)
// and the request itself; the page keeps the result in `track.quality`.
export const SCAN_VERSION = 3; // must match analysis/spectrum.py
const LOSSLESS_CODEC = /^(flac|alac|ape|wavpack|tta|mlp|truehd|pcm_)/;

export const QUALITY_VERDICTS = {
  lossless: { level: "ok", short: "Lossless", text: "Настоящий lossless: у спектра нет следов сжатия." },
  lossless_fake: { level: "bad", short: "Фейк", text: "Фейковый lossless: в файле без потерь лежит звук из сжатого формата." },
  lossless_restored: { level: "bad", short: "Дорисован", text: "Спектр дорисован: в lossless-файл положили сжатый звук и достроили верх частот." },
  lossy: { level: "ok", short: "Lossy", text: "Сжатый формат; битрейт оценён по обрезке частот." },
  lossy_full: { level: "ok", short: "Полный спектр", text: "Обрезки частот нет: высокий битрейт или малозаметное сжатие." },
  lossy_restored: { level: "bad", short: "Дорисован", text: "Спектр дорисован: верх частот достроен искусственно." }
};

/** Words for the codes the scan returns in `signs`. */
export function signText(sign) {
  if (sign.startsWith("cutoff:")) return "Спектр обрезан на " + (Number(sign.slice(7)) / 1000).toFixed(1) + " кГц";
  if (sign === "plateau") return "Над обрезкой дорисована вторая ступень спектра (спектральное расширение)";
  if (sign === "flat_top") return "Ровный «полочный» верх до края спектра: возможно, ИИ-расширение (признак неточный, смотри спектр)";
  return sign;
}

/** Average bitrate of the file from its size, when nothing better is known (includes tags and cover art, so a little too high). */
/** Results saved by an older version of the scan rules are not trusted. */
export const hasCurrentQuality = (track) => track?.quality?.version === SCAN_VERSION;

export function approxFileKbps(track) {
  const size = Number(track?.fileSize ?? track?.size);
  const duration = Number(track?.duration);
  return size > 0 && duration > 0 ? Math.round(size * 8 / duration / 1000) : null;
}

/** The bitrate the file claims: the scanned container value when there is one. */
export function fileKbps(track) {
  const scanned = hasCurrentQuality(track) ? Number(track.quality.file_kbps) : 0;
  return scanned > 0 ? scanned : approxFileKbps(track);
}

export function isLosslessTrack(track) {
  const codec = track?.quality?.codec;
  if (codec) return LOSSLESS_CODEC.test(codec);
  return /\.(wav|aiff?|aifc|flac|alac|ape|wv)$/i.test(String(track?.fileName ?? ""));
}

/** Value for the sort order: the estimated source bitrate; lossless-looking files count as 9999, unknown as -1. */
export function scannedSortValue(track) {
  const quality = hasCurrentQuality(track) ? track.quality : null;
  if (!quality) return -1;
  if (quality.verdict === "lossless") return 9999;
  if (quality.estimated_kbps) return quality.estimated_kbps;
  return quality.verdict === "lossy_full" ? 320 : 0;
}

/** { level, short, detail, title } for the "scanned" column; level is ok / warn / bad / none. */
export function describeQuality(track) {
  const quality = hasCurrentQuality(track) ? track.quality : null;
  if (!quality) return { level: "none", short: "—", title: "Не проверен: нажми «Проверить битрейт» или кнопку спектра у трека." };
  const info = QUALITY_VERDICTS[quality.verdict] ?? { level: "none", short: "?", text: "" };
  const claimed = fileKbps(track);
  const estimate = quality.estimated_kbps;
  let level = info.level;
  // the column shows a number: the bitrate the sound really has; only genuine lossless is a word
  let short = estimate ? "≈" + estimate : quality.verdict === "lossless" ? "Lossless" : claimed ? String(claimed) : "—";
  if (quality.verdict === "lossy" && estimate && claimed && estimate < claimed * 0.8 && estimate <= 256) level = "bad"; // says 320, sounds like 128
  if (quality.verdict === "lossy_restored") level = "warn";
  const lines = [info.text];
  if (quality.estimated_kbps && quality.verdict !== "lossless") lines.push("Оценка источника по спектру: ≈" + quality.estimated_kbps + " kbit/s.");
  if (claimed) lines.push("Битрейт файла: " + claimed + " kbit/s.");
  lines.push(...(quality.signs ?? []).map(signText));
  return { level, short, title: lines.join("\n") };
}

export function qualityBadgeHtml(track, escapeHtml) {
  const view = describeQuality(track);
  return '<span class="scan-badge" data-level="' + view.level + '" title="' + escapeHtml(view.title) + '">' + escapeHtml(view.short) + "</span>";
}

export function fileBitrateHtml(track, escapeHtml) {
  const value = fileKbps(track);
  const lossless = isLosslessTrack(track);
  return '<span class="bitrate-value" title="' + escapeHtml(hasCurrentQuality(track) && track.quality.file_kbps ? "Битрейт из файла" : "По размеру файла и длительности") + '">'
    + (value ? escapeHtml(String(value)) : "—") + "</span>" + (value ? '<small class="bitrate-unit">' + (lossless ? "lossless" : "kbps") + "</small>" : "");
}

/** Sends the file to the local server and returns the verdict (or throws). */
export async function requestQualityScan(file, extension, { signal, post }) {
  const response = await post("/api/audio/quality", file, extension, signal);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.error) throw new Error(data?.error || "Сервер вернул ошибку " + response.status + ".");
  return { ...data, scannedAt: Date.now() };
}

/** Runs `scan(track)` over the tracks, `parallel` at a time; reports progress and stops quickly on abort. Returns { done, failed }. */
export async function scanTracks(tracks, scan, { parallel = 2, signal, onProgress } = {}) {
  let next = 0;
  let done = 0;
  let failed = 0;
  const worker = async () => {
    while (next < tracks.length && !signal?.aborted) {
      const track = tracks[next++];
      try {
        await scan(track);
        done += 1;
      } catch (error) {
        if (signal?.aborted) return;
        failed += 1;
      }
      onProgress?.({ done, failed, total: tracks.length, track });
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, tracks.length) }, worker));
  return { done, failed };
}
