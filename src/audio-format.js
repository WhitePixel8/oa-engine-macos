// Reads bit depth / sample rate from the header of WAV, AIFF, FLAC and MP3 files (only the first bytes are read).
const HEADER_BYTES = 64 * 1024;
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };


// Anything ffmpeg can read goes into the converter. "mpeg" / "mpga" are how WhatsApp names a shared MP3 ("Song.mp3.mpeg").
export const INPUT_EXTENSIONS = new Set(["wav", "aif", "aiff", "aifc", "flac", "mp3", "mpeg", "mpga", "mp2", "ogg", "oga", "opus", "m4a", "aac", "wma", "wv", "ape", "alac", "amr", "caf", "mka"]);

export const isConvertibleInput = (name) => INPUT_EXTENSIONS.has(fileExtension(name));

// "Song.mp3.mpeg" -> "Song": every trailing audio extension is dropped before the new one is added.
export function stripAudioExtensions(name) {
  let stem = String(name ?? "");
  for (let guard = 0; guard < 4; guard += 1) {
    const extension = fileExtension(stem);
    if (!extension || !INPUT_EXTENSIONS.has(extension)) break;
    stem = stem.slice(0, -(extension.length + 1));
  }
  return stem || String(name ?? "");
}

export function fileExtension(name) {
  return String(name ?? "").toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] ?? "";
}

const text = (view, offset, length) => String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, length));

function readWav(view) {
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const id = text(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt " && offset + 24 <= view.byteLength) {
      let tag = view.getUint16(offset + 8, true);
      if (tag === 0xfffe && size >= 26 && offset + 34 <= view.byteLength) tag = view.getUint16(offset + 32, true);
      return {
        container: "wav", channels: view.getUint16(offset + 10, true), sampleRate: view.getUint32(offset + 12, true),
        bitDepth: view.getUint16(offset + 22, true), float: tag === 3
      };
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

function readAiff(view) {
  const compressed = text(view, 8, 4) === "AIFC";
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const id = text(view, offset, 4);
    const size = view.getUint32(offset + 4, false);
    if (id === "COMM" && offset + 26 <= view.byteLength) {
      const exponent = view.getUint16(offset + 16, false) & 0x7fff;
      const mantissa = view.getUint32(offset + 18, false) * 2 ** 32 + view.getUint32(offset + 22, false);
      const type = compressed && offset + 34 <= view.byteLength ? text(view, offset + 26, 4) : "NONE";
      return {
        container: "aiff", channels: view.getUint16(offset + 8, false), bitDepth: view.getUint16(offset + 14, false),
        sampleRate: Math.round(mantissa * 2 ** (exponent - 16383 - 63)), float: /^fl(32|64)$/i.test(type)
      };
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

function readFlac(view) {
  if (view.byteLength < 26 || (view.getUint8(4) & 0x7f) !== 0) return null;
  const b = (index) => view.getUint8(18 + index);
  return {
    container: "flac", sampleRate: (b(0) << 12) | (b(1) << 4) | (b(2) >> 4), channels: ((b(2) >> 1) & 7) + 1,
    bitDepth: (((b(2) & 1) << 4) | (b(3) >> 4)) + 1, float: false
  };
}

function readMp3(view) {
  let offset = 0;
  if (text(view, 0, 3) === "ID3" && view.byteLength > 10) {
    offset = 10 + ((view.getUint8(6) & 0x7f) << 21 | (view.getUint8(7) & 0x7f) << 14 | (view.getUint8(8) & 0x7f) << 7 | (view.getUint8(9) & 0x7f));
  }
  for (let index = offset; index + 4 <= view.byteLength; index += 1) {
    const header = view.getUint32(index, false);
    const version = (header >> 19) & 3;
    const rate = (header >> 10) & 3;
    if ((header >>> 21) === 0x7ff && version !== 1 && ((header >> 17) & 3) !== 0 && rate !== 3 && ((header >> 12) & 15) !== 15) {
      return { container: "mp3", sampleRate: MP3_RATES[version][rate], bitDepth: null, float: false, channels: ((header >> 6) & 3) === 3 ? 1 : 2 };
    }
  }
  return null;
}

// Returns { container, sampleRate, bitDepth (null for lossy), float, channels } or null when the header is not understood.
export async function readAudioFormat(file) {
  try {
    const view = new DataView(await file.slice(0, HEADER_BYTES).arrayBuffer());
    const marker = view.byteLength >= 12 ? text(view, 0, 4) : "";
    if (marker === "RIFF" && text(view, 8, 4) === "WAVE") return readWav(view);
    if (marker === "FORM") return readAiff(view);
    if (marker === "fLaC") return readFlac(view);
    return readMp3(view);
  } catch {
    return null;
  }
}

export function describeFormat(format) {
  if (!format) return "формат не определён";
  const rate = format.sampleRate ? (format.sampleRate / 1000).toFixed(format.sampleRate % 1000 ? 1 : 0).replace(/\.0$/, "") + " kHz" : "?";
  return (format.bitDepth ? format.bitDepth + "-bit" + (format.float ? " float" : "") : "без разрядности") + " · " + rate;
}

// Filter buckets of the library analysis panel.
export function formatMatchesFilter(format, filter) {
  if (filter === "all") return true;
  if (!format) return filter === "unknown";
  if (filter === "lossy") return format.bitDepth == null;
  if (filter === "rate-other") return ![44100, 48000].includes(format.sampleRate);
  if (filter.startsWith("bits-")) return format.bitDepth === Number(filter.slice(5));
  if (filter.startsWith("rate-")) return format.sampleRate === Number(filter.slice(5));
  return false;
}

// Nothing to do when the file already has the wanted depth (and rate).
export function isAlreadyInTargetFormat(format, targetBits, targetRate) {
  if (!format?.bitDepth) return false;
  const sameBits = format.bitDepth === targetBits && (targetBits === 32 ? format.float || format.container === "aiff" : !format.float); // 32-bit target = float WAV, integer AIFF
  return sameBits && (!targetRate || targetRate === format.sampleRate);
}
