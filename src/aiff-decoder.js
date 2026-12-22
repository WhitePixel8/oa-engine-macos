function readText(view, offset, length) {
  let value = "";
  for (let index = 0; index < length; index += 1) value += String.fromCharCode(view.getUint8(offset + index));
  return value;
}

function readExtended80(view, offset) {
  const exponentWord = view.getUint16(offset, false);
  const exponent = exponentWord & 0x7fff;
  const high = view.getUint32(offset + 2, false);
  const low = view.getUint32(offset + 6, false);
  const mantissa = high * 0x100000000 + low;
  const value = mantissa * (2 ** (exponent - 16383 - 63));
  return exponentWord & 0x8000 ? -value : value;
}

function readSigned24(view, offset, littleEndian) {
  const first = view.getUint8(offset + (littleEndian ? 2 : 0));
  const second = view.getUint8(offset + 1);
  const third = view.getUint8(offset + (littleEndian ? 0 : 2));
  let value = (first << 16) | (second << 8) | third;
  if (value & 0x800000) value -= 0x1000000;
  return value / 0x800000;
}

export function decodeAiffPcm(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12) throw new TypeError("Файл слишком короткий для AIFF.");
  const view = new DataView(buffer);
  if (readText(view, 0, 4) !== "FORM") throw new TypeError("Это не AIFF/AIF-контейнер.");
  const formType = readText(view, 8, 4);
  if (formType !== "AIFF" && formType !== "AIFC") throw new TypeError("Поддерживаются только AIFF и AIFC.");

  let channels = 0;
  let declaredFrames = 0;
  let sampleSize = 0;
  let sampleRate = 0;
  let compression = formType === "AIFF" ? "NONE" : "";
  let soundDataOffset = -1;
  let soundDataLength = 0;
  let offset = 12;

  while (offset + 8 <= view.byteLength) {
    const chunkName = readText(view, offset, 4);
    const chunkLength = view.getUint32(offset + 4, false);
    const chunkDataOffset = offset + 8;
    const chunkEnd = chunkDataOffset + chunkLength;
    if (chunkEnd > view.byteLength) throw new TypeError("Повреждённый AIFF: неполный блок данных.");
    if (chunkName === "COMM" && chunkLength >= 18) {
      channels = view.getUint16(chunkDataOffset, false);
      declaredFrames = view.getUint32(chunkDataOffset + 2, false);
      sampleSize = view.getUint16(chunkDataOffset + 6, false);
      sampleRate = readExtended80(view, chunkDataOffset + 8);
      if (formType === "AIFC" && chunkLength >= 22) compression = readText(view, chunkDataOffset + 18, 4);
    } else if (chunkName === "SSND" && chunkLength >= 8) {
      const soundOffset = view.getUint32(chunkDataOffset, false);
      soundDataOffset = chunkDataOffset + 8 + soundOffset;
      soundDataLength = chunkLength - 8 - soundOffset;
    }
    offset = chunkEnd + (chunkLength & 1);
  }

  if (!channels || channels > 8 || !declaredFrames || !Number.isFinite(sampleRate) || sampleRate < 4000 || sampleRate > 384000) {
    throw new TypeError("Не удалось прочитать число каналов, кадров или частоту дискретизации AIFF.");
  }
  if (soundDataOffset < 0 || soundDataOffset > view.byteLength) throw new TypeError("В AIFF отсутствует блок звуковых данных.");
  const littleEndian = compression === "sowt";
  const isFloat = compression === "fl32" || compression === "FL32" || compression === "fl64" || compression === "FL64";
  const isPcm = compression === "NONE" || compression === "twos" || littleEndian;
  if (!isPcm && !isFloat) throw new TypeError("Сжатие AIFF/AIFC «" + compression + "» не поддерживается.");
  if (isFloat && ![32, 64].includes(sampleSize)) throw new TypeError("Неподдерживаемая разрядность float-AIFF.");
  if (isPcm && ![8, 16, 24, 32].includes(sampleSize)) throw new TypeError("Поддерживаются PCM AIFF 8/16/24/32 bit.");

  const bytesPerSample = sampleSize / 8;
  const frameCount = Math.min(declaredFrames, Math.floor(soundDataLength / (channels * bytesPerSample)));
  if (!frameCount) throw new TypeError("В AIFF нет доступных аудиокадров.");
  const channelData = Array.from({ length: channels }, () => new Float32Array(frameCount));
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sampleOffset = soundDataOffset + (frame * channels + channel) * bytesPerSample;
      let sample;
      if (isFloat) {
        sample = sampleSize === 32 ? view.getFloat32(sampleOffset, littleEndian) : view.getFloat64(sampleOffset, littleEndian);
      } else if (sampleSize === 8) {
        sample = view.getInt8(sampleOffset) / 128;
      } else if (sampleSize === 16) {
        sample = view.getInt16(sampleOffset, littleEndian) / 32768;
      } else if (sampleSize === 24) {
        sample = readSigned24(view, sampleOffset, littleEndian);
      } else {
        sample = view.getInt32(sampleOffset, littleEndian) / 0x80000000;
      }
      channelData[channel][frame] = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    }
  }
  return { channels: channelData, sampleRate: Math.round(sampleRate), frameCount };
}

export function encodePcmWav(decoded) {
  const channelCount = decoded.channels.length;
  const dataLength = decoded.frameCount * channelCount * 2;
  const output = new ArrayBuffer(44 + dataLength);
  const view = new DataView(output);
  const encoder = new TextEncoder();
  const writeText = (at, value) => encoder.encodeInto(value, new Uint8Array(output, at, value.length));
  writeText(0, "RIFF");
  view.setUint32(4, output.byteLength - 8, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, decoded.sampleRate, true);
  view.setUint32(28, decoded.sampleRate * channelCount * 2, true);
  view.setUint16(32, channelCount * 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataLength, true);
  for (let frame = 0; frame < decoded.frameCount; frame += 1) {
    for (let channel = 0; channel < channelCount; channel += 1) {
      const sample = Math.max(-1, Math.min(1, decoded.channels[channel][frame]));
      const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(44 + (frame * channelCount + channel) * 2, value, true);
    }
  }
  return new Blob([output], { type: "audio/wav" });
}
