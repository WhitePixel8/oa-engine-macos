const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
const CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function buildOnsetEnvelope(samples, sampleRate, frameSize = 1024, hopSize = 512) {
  if (!samples?.length || sampleRate <= 0 || samples.length < frameSize * 3) return [];

  const rmsFrames = [];
  let squareSum = 0;
  for (let offset = 0; offset < frameSize; offset += 1) {
    squareSum += samples[offset] * samples[offset];
  }
  for (let start = 0; start + frameSize <= samples.length; start += hopSize) {
    rmsFrames.push(Math.sqrt(Math.max(0, squareSum) / frameSize));
    if (start + frameSize + hopSize > samples.length) continue;
    if (hopSize <= frameSize) {
      for (let offset = 0; offset < hopSize; offset += 1) {
        const removed = samples[start + offset];
        const added = samples[start + frameSize + offset];
        squareSum += (added * added) - (removed * removed);
      }
    } else {
      squareSum = 0;
      for (let offset = 0; offset < frameSize; offset += 1) {
        const value = samples[start + hopSize + offset];
        squareSum += value * value;
      }
    }
  }

  const changes = new Float32Array(rmsFrames.length);
  let average = 0;
  for (let index = 1; index < rmsFrames.length; index += 1) {
    const change = Math.max(0, rmsFrames[index] - rmsFrames[index - 1]);
    changes[index] = change;
    average += change;
  }
  average /= Math.max(1, changes.length - 1);

  for (let index = 0; index < changes.length; index += 1) {
    changes[index] = Math.max(0, changes[index] - average * 0.2);
  }
  return changes;
}

export function estimateTempo(samples, sampleRate, options = {}) {
  const { minimumBpm = 65, maximumBpm = 180 } = options;
  const frameSize = 1024;
  const hopSize = 128;
  const envelope = buildOnsetEnvelope(samples, sampleRate, frameSize, hopSize);
  if (envelope.length < 24) return { bpm: null, confidence: 0 };

  const framesPerSecond = sampleRate / hopSize;
  const minimumLag = Math.max(2, Math.floor((60 * framesPerSecond) / maximumBpm));
  const maximumLag = Math.min(envelope.length - 2, Math.ceil((60 * framesPerSecond) / minimumBpm));
  let bestLag = 0;
  let bestScore = -Infinity;
  let secondScore = -Infinity;
  const correlations = new Map();

  for (let lag = minimumLag; lag <= maximumLag; lag += 1) {
    let product = 0;
    let firstEnergy = 0;
    let secondEnergy = 0;
    for (let index = lag; index < envelope.length; index += 1) {
      const first = envelope[index];
      const second = envelope[index - lag];
      product += first * second;
      firstEnergy += first * first;
      secondEnergy += second * second;
    }
    const score = product / Math.sqrt(Math.max(1e-12, firstEnergy * secondEnergy));
    correlations.set(lag, score);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestLag = lag;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  if (!bestLag || bestScore < 0.08) return { bpm: null, confidence: 0 };

  const alternatives = [bestLag * 2, bestLag / 2].filter((lag) => lag >= minimumLag && lag <= maximumLag);
  for (const lag of alternatives) {
    const candidateScore = correlations.get(Math.round(lag)) ?? 0;
    if (candidateScore >= bestScore * 0.92 && lag < bestLag) bestLag = Math.round(lag);
  }

  const previous = correlations.get(bestLag - 1);
  const current = correlations.get(bestLag);
  const next = correlations.get(bestLag + 1);
  const curvature = previous - (2 * current) + next;
  const offset = Number.isFinite(curvature) && Math.abs(curvature) > 1e-12
    ? clamp(0.5 * (previous - next) / curvature, -0.5, 0.5)
    : 0;
  const bpm = (60 * framesPerSecond) / (bestLag + offset);
  const confidence = clamp((bestScore - Math.max(0, secondScore)) * 1.8, 0, 1);
  return { bpm: Math.round(bpm), confidence: Number(confidence.toFixed(3)) };
}

function fft(real, imaginary) {
  const length = real.length;
  let reversed = 0;
  for (let index = 1; index < length; index += 1) {
    let bit = length >> 1;
    while (reversed & bit) {
      reversed ^= bit;
      bit >>= 1;
    }
    reversed ^= bit;
    if (index < reversed) {
      [real[index], real[reversed]] = [real[reversed], real[index]];
      [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]];
    }
  }

  for (let size = 2; size <= length; size <<= 1) {
    const half = size >> 1;
    const angle = (-2 * Math.PI) / size;
    const stepReal = Math.cos(angle);
    const stepImaginary = Math.sin(angle);
    for (let start = 0; start < length; start += size) {
      let twiddleReal = 1;
      let twiddleImaginary = 0;
      for (let offset = 0; offset < half; offset += 1) {
        const evenIndex = start + offset;
        const oddIndex = evenIndex + half;
        const oddReal = real[oddIndex] * twiddleReal - imaginary[oddIndex] * twiddleImaginary;
        const oddImaginary = real[oddIndex] * twiddleImaginary + imaginary[oddIndex] * twiddleReal;
        real[oddIndex] = real[evenIndex] - oddReal;
        imaginary[oddIndex] = imaginary[evenIndex] - oddImaginary;
        real[evenIndex] += oddReal;
        imaginary[evenIndex] += oddImaginary;
        const nextReal = twiddleReal * stepReal - twiddleImaginary * stepImaginary;
        twiddleImaginary = twiddleReal * stepImaginary + twiddleImaginary * stepReal;
        twiddleReal = nextReal;
      }
    }
  }
}

function correlation(first, second) {
  const firstMean = first.reduce((sum, value) => sum + value, 0) / first.length;
  const secondMean = second.reduce((sum, value) => sum + value, 0) / second.length;
  let numerator = 0;
  let firstVariance = 0;
  let secondVariance = 0;
  for (let index = 0; index < first.length; index += 1) {
    const firstDelta = first[index] - firstMean;
    const secondDelta = second[index] - secondMean;
    numerator += firstDelta * secondDelta;
    firstVariance += firstDelta * firstDelta;
    secondVariance += secondDelta * secondDelta;
  }
  return numerator / Math.sqrt(Math.max(1e-12, firstVariance * secondVariance));
}

// Essentia's "edma" profiles (Faraldo 2016), tuned on electronic dance music: used when the track's genre is electronic.
const EDMA_MAJOR = [0.16519551, 0.04749026, 0.08293076, 0.06687112, 0.09994645, 0.09274123, 0.05294487, 0.13995079, 0.05117604, 0.09131817, 0.05591282, 0.05943778];
const EDMA_MINOR = [0.17235348, 0.04, 0.0761009, 0.12112714, 0.05150168, 0.08914627, 0.03988952, 0.14079103, 0.08916624, 0.05385052, 0.0617163, 0.05931569];

function matchKey(chroma, major, minor) {
  let best = { score: -Infinity, note: 0, mode: "major" };
  let runnerUp = -Infinity;
  for (let note = 0; note < 12; note += 1) {
    for (const [mode, profile] of [["major", major], ["minor", minor]]) {
      const rotated = profile.map((_, interval) => chroma[(note + interval) % 12]);
      const score = correlation(rotated, profile);
      if (score > best.score) {
        runnerUp = best.score;
        best = { score, note, mode };
      } else if (score > runnerUp) {
        runnerUp = score;
      }
    }
  }
  const isMinor = best.mode === "minor";
  return {
    key: `${NOTE_NAMES[best.note]} ${isMinor ? "minor" : "major"}`,
    camelot: isMinor ? CAMELOT_MINOR[best.note] : CAMELOT_MAJOR[best.note],
    confidence: Number(clamp((best.score - runnerUp) * 2.5, 0, 1).toFixed(3))
  };
}

// Same method as estimate_key in analysis/local_audio.py: change both together (that comment says why it is built this way).
export function estimateKey(samples, sampleRate, options = {}) {
  const fftSize = options.fftSize ?? 8192;
  const empty = { key: null, camelot: null, confidence: 0, chroma: Array(12).fill(0), electronic: null };
  if (!samples?.length || sampleRate <= 0 || samples.length < fftSize) return empty;

  const lowerClass = [];
  const upperShare = [];
  const firstBin = Math.ceil((60 * fftSize) / sampleRate);
  const lastBin = Math.min(fftSize / 2, Math.floor((2000 * fftSize) / sampleRate));
  for (let bin = firstBin; bin <= lastBin; bin += 1) {
    const midi = 69 + 12 * Math.log2((bin * sampleRate) / fftSize / 440);
    const lower = Math.floor(midi);
    lowerClass.push(((lower % 12) + 12) % 12);
    upperShare.push(midi - lower);
  }
  const hann = new Float64Array(fftSize);
  for (let index = 0; index < fftSize; index += 1) hann[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (fftSize - 1));
  const chroma = Array(12).fill(0);
  const real = new Float64Array(fftSize);
  const imaginary = new Float64Array(fftSize);
  const magnitudes = new Float64Array(lowerClass.length);

  for (let start = 0; start + fftSize <= samples.length; start += fftSize / 2) {
    imaginary.fill(0);
    for (let index = 0; index < fftSize; index += 1) real[index] = samples[start + index] * hann[index];
    fft(real, imaginary);
    let peak = 0;
    for (let index = 0; index < magnitudes.length; index += 1) {
      const bin = firstBin + index;
      magnitudes[index] = Math.hypot(real[bin], imaginary[bin]);
      if (magnitudes[index] > peak) peak = magnitudes[index];
    }
    if (peak < 1e-9) continue;
    for (let index = 0; index < magnitudes.length; index += 1) {
      const value = magnitudes[index] / peak;
      chroma[lowerClass[index]] += value * (1 - upperShare[index]);
      chroma[(lowerClass[index] + 1) % 12] += value * upperShare[index];
    }
  }

  const total = chroma.reduce((sum, value) => sum + value, 0);
  if (total < 1e-8) return empty;
  const normalizedChroma = chroma.map((value) => value / total);
  return {
    ...matchKey(normalizedChroma, MAJOR_PROFILE, MINOR_PROFILE),
    chroma: normalizedChroma.map((value) => Number(value.toFixed(4))),
    electronic: matchKey(normalizedChroma, EDMA_MAJOR, EDMA_MINOR)
  };
}

// Same formula as analysis/local_audio.py (estimate_energy): change both together. Loudness alone put almost every mastered club
// track at 97-100, so energy also weighs tempo, drum punch, brightness and how much of the track runs at full power.
// [weight, value that scores 0, value that scores 1]
const ENERGY_PARTS = {
  loudness: [0.25, -16, -6],
  tempo: [0.15, 100, 140],
  punch: [0.25, 0.075, 0.13],
  brightness: [0.15, -2.4, -1.2],
  drive: [0.2, 0.45, 0.8]
};
const ENERGY_FRAME = 4096;

function percentile(values, share) { // linear interpolation, as numpy.percentile
  const sorted = Float64Array.from(values).sort();
  const position = (sorted.length - 1) * share;
  const low = Math.floor(position);
  const high = Math.min(sorted.length - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

function energyComponents(samples, sampleRate, bpm) {
  const hop = Math.max(1, Math.floor(sampleRate / 2));
  const frameCount = samples.length >= ENERGY_FRAME ? Math.floor((samples.length - ENERGY_FRAME) / hop) + 1 : 0;
  if (frameCount < 4) return null;
  const decibels = new Float64Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let index = frame * hop, end = index + ENERGY_FRAME; index < end; index += 1) sum += samples[index] * samples[index];
    decibels[frame] = 10 * Math.log10(sum / ENERGY_FRAME + 1e-12);
  }
  const loudest = decibels.reduce((maximum, value) => Math.max(maximum, value), -Infinity);
  const real = new Float64Array(ENERGY_FRAME);
  const imaginary = new Float64Array(ENERGY_FRAME);
  const highBin = Math.floor(2000 * ENERGY_FRAME / sampleRate) + 1;
  const playing = [];
  const highShares = [];
  for (let frame = 0; frame < frameCount; frame += 1) {
    if (decibels[frame] <= loudest - 30) continue; // silence and fade tails
    playing.push(decibels[frame]);
    const start = frame * hop;
    for (let index = 0; index < ENERGY_FRAME; index += 1) {
      real[index] = samples[start + index] * (0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (ENERGY_FRAME - 1)));
    }
    imaginary.fill(0);
    fft(real, imaginary);
    let total = 0;
    let high = 0;
    for (let bin = 0; bin <= ENERGY_FRAME / 2; bin += 1) {
      const power = real[bin] * real[bin] + imaginary[bin] * imaginary[bin];
      total += power;
      if (bin >= highBin) high += power;
    }
    highShares.push(high / (total + 1e-12));
  }
  const small = 128;
  const envelopeLength = Math.floor(samples.length / small);
  let envelopeSum = 0;
  let riseSum = 0;
  let previous = 0;
  for (let block = 0; block < envelopeLength; block += 1) {
    let sum = 0;
    for (let index = block * small, end = index + small; index < end; index += 1) sum += samples[index] * samples[index];
    const level = Math.sqrt(sum / small);
    if (block) riseSum += Math.max(0, level - previous);
    envelopeSum += level;
    previous = level;
  }
  const tempo = Number(bpm) || estimateTempo(samples, sampleRate).bpm || 120;
  const top = percentile(playing, 0.95) - 3;
  return {
    loudness: percentile(playing, 0.75),
    tempo: tempo < 90 ? tempo * 2 : tempo,
    punch: (riseSum / Math.max(1, envelopeLength - 1)) / (envelopeSum / Math.max(1, envelopeLength) + 1e-12),
    brightness: Math.log10(percentile(highShares, 0.5) + 1e-6),
    drive: playing.filter((value) => value > top).length / playing.length
  };
}

export function estimateEnergy(samples, sampleRate = 11025, bpm = null) {
  const components = samples?.length ? energyComponents(samples, sampleRate, bpm) : null;
  if (!components) return { value: null, label: "unknown", components: {} };
  let score = 0;
  for (const [name, [weight, low, high]] of Object.entries(ENERGY_PARTS)) score += weight * clamp((components[name] - low) / (high - low), 0, 1);
  const value = Math.round(score * 100);
  const label = value >= 72 ? "high" : value >= 42 ? "medium" : "low";
  return { value, label, components: Object.fromEntries(Object.entries(components).map(([name, part]) => [name, Number(part.toFixed(4))])) };
}

export function downmixChannelsAndResample(channels, sourceRate, sourceLength, targetRate = 11025) {
  if (!Array.isArray(channels) || !channels.length || !Number.isFinite(sourceRate) || sourceRate <= 0
    || !Number.isInteger(sourceLength) || sourceLength <= 0 || !Number.isFinite(targetRate) || targetRate <= 0) {
    throw new TypeError("Недостаточно аудиоданных для понижения частоты дискретизации.");
  }
  const ratio = sourceRate / targetRate;
  const outputLength = Math.ceil(sourceLength / ratio);
  const output = new Float32Array(outputLength);

  for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
    const sourceIndex = outputIndex * ratio;
    const left = Math.floor(sourceIndex);
    const right = Math.min(sourceLength - 1, left + 1);
    const interpolation = sourceIndex - left;
    let sample = 0;
    for (const channel of channels) sample += channel[left] * (1 - interpolation) + channel[right] * interpolation;
    output[outputIndex] = sample / channels.length;
  }
  return output;
}

export function downmixAndResample(audioBuffer, targetRate = 11025) {
  const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, index) => audioBuffer.getChannelData(index));
  const output = downmixChannelsAndResample(channels, audioBuffer.sampleRate, audioBuffer.length, targetRate);
  return { samples: output, sampleRate: targetRate, duration: audioBuffer.duration };
}

export function makeFrequencyWaveform(samples, sampleRate, columns = 1024) {
  if (!samples?.length || !Number.isFinite(sampleRate) || sampleRate <= 0 || columns < 1) return [];
  const lowCutoff = Math.min(150, sampleRate * 0.4);
  const midCutoff = Math.min(2000, sampleRate * 0.45);
  const lowCoefficient = 1 - Math.exp(-2 * Math.PI * lowCutoff / sampleRate);
  const midCoefficient = 1 - Math.exp(-2 * Math.PI * midCutoff / sampleRate);
  const lowSquares = new Float64Array(columns);
  const midSquares = new Float64Array(columns);
  const highSquares = new Float64Array(columns);
  const counts = new Uint32Array(columns);
  let lowState = 0;
  let midState = 0;

  for (let index = 0; index < samples.length; index += 1) {
    const sample = Number.isFinite(samples[index]) ? samples[index] : 0;
    lowState += lowCoefficient * (sample - lowState);
    midState += midCoefficient * (sample - midState);
    const middle = midState - lowState;
    const high = sample - midState;
    const column = Math.min(columns - 1, Math.floor(index * columns / samples.length));
    lowSquares[column] += lowState * lowState;
    midSquares[column] += middle * middle;
    highSquares[column] += high * high;
    counts[column] += 1;
  }

  const magnitudes = Array.from({ length: columns }, (_, index) => {
    const count = Math.max(1, counts[index]);
    return [Math.sqrt(lowSquares[index] / count), Math.sqrt(midSquares[index] / count), Math.sqrt(highSquares[index] / count)];
  });
  const maximum = Math.max(1e-8, ...magnitudes.map((bands) => bands.reduce((sum, value) => sum + value, 0)));
  return magnitudes.map(([low, mid, high]) => ({
    low: Number((low / maximum).toFixed(3)),
    mid: Number((mid / maximum).toFixed(3)),
    high: Number((high / maximum).toFixed(3))
  }));
}

export function chooseAnalysisWindows(samples, sampleRate, windowSeconds = 10) {
  const windowLength = Math.min(samples.length, Math.max(1, Math.floor(sampleRate * windowSeconds)));
  if (samples.length <= windowLength) return [samples];
  const starts = Array.from(new Set([0.14, 0.5, 0.78].map((position) => Math.floor((samples.length - windowLength) * position))));
  return starts.map((start) => samples.slice(start, start + windowLength));
}

export function aggregateGenrePredictions(segmentPredictions) {
  if (!segmentPredictions?.length) return { top: [], profile: {}, agreement: 0, confidence: "low", margin: 0 };
  const totals = new Map();
  const winners = new Map();

  for (const predictions of segmentPredictions) {
    const topGenre = predictions[0]?.genre;
    if (topGenre) winners.set(topGenre, (winners.get(topGenre) ?? 0) + 1);
    for (const prediction of predictions) {
      if (!prediction?.genre || !Number.isFinite(prediction.score)) continue;
      const current = totals.get(prediction.genre) ?? { score: 0, count: 0 };
      current.score += prediction.score;
      current.count += 1;
      totals.set(prediction.genre, current);
    }
  }

  const top = Array.from(totals.entries())
    .map(([genre, entry]) => ({ genre, score: entry.score / segmentPredictions.length, votes: winners.get(genre) ?? 0 }))
    .sort((first, second) => second.score - first.score);
  const profile = Object.fromEntries(top.map(({ genre, score }) => [genre, Number(score.toFixed(6))]));
  const ranked = top.slice(0, 3);
  const agreement = ranked.length ? ranked[0].votes / segmentPredictions.length : 0;
  const margin = ranked.length > 1 ? ranked[0].score - ranked[1].score : ranked[0]?.score ?? 0;
  const relativeMargin = ranked[0]?.score > 0 ? margin / ranked[0].score : 0;
  const confidence = agreement >= 0.8 && relativeMargin >= 0.35
    ? "high"
    : agreement >= 0.66 && relativeMargin >= 0.12 ? "medium" : "low";
  return {
    top: ranked,
    profile,
    agreement: Number(agreement.toFixed(2)),
    confidence,
    margin: Number(margin.toFixed(3)),
    relativeMargin: Number(relativeMargin.toFixed(3))
  };
}
