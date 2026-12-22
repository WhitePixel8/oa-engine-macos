import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateGenrePredictions,
  chooseAnalysisWindows,
  downmixChannelsAndResample,
  downmixAndResample,
  estimateEnergy,
  estimateKey,
  estimateTempo,
  makeFrequencyWaveform
} from "../src/audio-analysis.js";

function makeClickTrack(bpm, seconds = 12, sampleRate = 11025) {
  const samples = new Float32Array(seconds * sampleRate);
  const beatLength = Math.round((60 * sampleRate) / bpm);
  for (let start = 0; start < samples.length; start += beatLength) {
    for (let offset = 0; offset < sampleRate * 0.08 && start + offset < samples.length; offset += 1) {
      const time = offset / sampleRate;
      samples[start + offset] += Math.sin(2 * Math.PI * 72 * time) * Math.exp(-time * 32);
    }
  }
  return samples;
}

function makeChordProgression(sampleRate = 11025, seconds = 16) {
  const samples = new Float32Array(seconds * sampleRate);
  const chords = [
    [261.63, 329.63, 392],
    [174.61, 220, 261.63],
    [196, 246.94, 293.66],
    [261.63, 329.63, 392]
  ];
  const chordLength = samples.length / chords.length;
  for (let chordIndex = 0; chordIndex < chords.length; chordIndex += 1) {
    const frequencies = chords[chordIndex];
    for (let index = chordIndex * chordLength; index < (chordIndex + 1) * chordLength; index += 1) {
      const time = index / sampleRate;
      const localTime = (index - chordIndex * chordLength) / sampleRate;
      const attack = Math.min(1, localTime * 8);
      const envelope = attack * (0.82 + 0.18 * Math.sin(2 * Math.PI * 0.25 * time));
      samples[index] = frequencies.reduce((sum, frequency) => sum + Math.sin(2 * Math.PI * frequency * time), 0) * envelope / 5;
    }
  }
  return samples;
}

test("tempo analysis recovers a steady 120 BPM pulse", () => {
  const result = estimateTempo(makeClickTrack(120), 11025);
  assert.ok(Math.abs(result.bpm - 120) <= 3, `expected near 120 BPM, received ${result.bpm}`);
  assert.ok(result.confidence >= 0);
});

test("tempo analysis resolves a 122 BPM pulse without coarse lag rounding", () => {
  const result = estimateTempo(makeClickTrack(122), 11025);
  assert.ok(Math.abs(result.bpm - 122) <= 1, `expected near 122 BPM, received ${result.bpm}`);
});

test("key analysis returns the major key for a diatonic C progression", () => {
  const result = estimateKey(makeChordProgression(), 11025);
  assert.equal(result.key, "C major");
  assert.equal(result.camelot, "8B");
});

test("energy ranks a punchy bright beat well above a soft pad, not everything near 100", () => {
  const beat = makeClickTrack(128, 16);
  let seed = 1;
  for (let index = 0; index < beat.length; index += 1) {
    seed = (seed * 16807) % 2147483647;
    const sinceBeat = index % Math.round(11025 * 60 / 128 / 2); // a hi-hat burst on every off-beat
    beat[index] = beat[index] * 0.9 + (sinceBeat < 600 ? (seed / 2147483647 - 0.5) * 0.5 * Math.exp(-sinceBeat / 150) : 0);
  }
  const pad = makeChordProgression(11025, 16).map((value) => value * 0.3);
  const loud = estimateEnergy(beat, 11025, 128);
  const soft = estimateEnergy(pad, 11025, 100);
  assert.ok(loud.value - soft.value >= 25, `beat ${loud.value} vs pad ${soft.value}`);
  assert.equal(soft.label, "low");
  assert.equal(estimateEnergy(new Float32Array(10)).value, null);
});

test("analysis samples three spaced sections of a long track", () => {
  const samples = Float32Array.from({ length: 30 }, (_, index) => index);
  const windows = chooseAnalysisWindows(samples, 1, 5);
  assert.equal(windows.length, 3);
  assert.deepEqual(windows.map((window) => window.length), [5, 5, 5]);
  assert.notEqual(windows[0][0], windows[2][0]);
});

test("audio buffers are downmixed and resampled", () => {
  const audioBuffer = {
    sampleRate: 4,
    length: 8,
    duration: 2,
    numberOfChannels: 2,
    getChannelData(channel) {
      return channel === 0 ? Float32Array.from([0, 1, 0, -1, 0, 1, 0, -1]) : Float32Array.from([0, -1, 0, 1, 0, -1, 0, 1]);
    }
  };
  const result = downmixAndResample(audioBuffer, 2);
  assert.equal(result.samples.length, 4);
  assert.equal(result.duration, 2);
  assert.deepEqual(Array.from(result.samples), [0, 0, 0, 0]);
  assert.deepEqual(
    Array.from(downmixChannelsAndResample([audioBuffer.getChannelData(0), audioBuffer.getChannelData(1)], 4, 8, 2)),
    Array.from(result.samples)
  );
});

test("frequency waveform separates bass, middle, and high energy", () => {
  const sampleRate = 11025;
  const samples = Float32Array.from({ length: sampleRate }, (_, index) => Math.sin(2 * Math.PI * 80 * index / sampleRate));
  const waveform = makeFrequencyWaveform(samples, sampleRate, 16);
  assert.equal(waveform.length, 16);
  assert.ok(waveform.every((column) => column.low > column.mid && column.low > column.high));
  assert.ok(waveform.every((column) => column.low + column.mid + column.high <= 1.001));
});

test("genre aggregation lowers confidence when audio sections disagree", () => {
  const confident = aggregateGenrePredictions([
    [{ genre: "Deep House", score: 0.72 }, { genre: "Tech House", score: 0.14 }],
    [{ genre: "Deep House", score: 0.69 }, { genre: "Tech House", score: 0.18 }],
    [{ genre: "Deep House", score: 0.7 }, { genre: "Tech House", score: 0.16 }]
  ]);
  const uncertain = aggregateGenrePredictions([
    [{ genre: "Deep House", score: 0.4 }, { genre: "Tech House", score: 0.36 }],
    [{ genre: "Tech House", score: 0.43 }, { genre: "Deep House", score: 0.35 }],
    [{ genre: "Breakbeat", score: 0.38 }, { genre: "Tech House", score: 0.34 }]
  ]);
  assert.equal(confident.confidence, "high");
  assert.equal(uncertain.confidence, "low");
  assert.equal(uncertain.agreement, 0.33);
});

test("genre aggregation keeps a full local-learning profile beyond the visible top three", () => {
  const result = aggregateGenrePredictions([
    ["Tech House", "Indie Dance", "House", "Afro House"].map((genre, index) => ({ genre, score: 0.4 - index * 0.05 })),
    ["Tech House", "Indie Dance", "House", "Afro House"].map((genre, index) => ({ genre, score: 0.38 - index * 0.04 }))
  ]);
  assert.equal(result.top.length, 3);
  assert.equal(result.profile["Afro House"], 0.255);
});
