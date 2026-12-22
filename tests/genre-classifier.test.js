import test from "node:test";
import assert from "node:assert/strict";
import { classifierMatch, examGenreClassifier, personalTop, predictGenre, trainGenreClassifier } from "../src/genre-classifier.js";

const GENRES = ["Deep House", "Tech House", "Indie Dance"];

function random(seed) {
  let value = seed;
  return () => (value = (value * 1664525 + 1013904223) >>> 0) / 4294967296;
}

function dataset({ perGenre = 20, noise = 0.2, shuffleLabels = false, seed = 5 } = {}) {
  const next = random(seed);
  const gauss = () => Array.from({ length: 6 }, next).reduce((sum, value) => sum + value, 0) / 0.7 - 4.28;
  const directions = GENRES.map(() => Array.from({ length: 512 }, gauss));
  const examples = [];
  GENRES.forEach((genre, index) => {
    for (let item = 0; item < perGenre; item += 1) {
      const raw = directions[index].map((value) => value * 0.12 + gauss() * noise);
      const norm = Math.sqrt(raw.reduce((sum, value) => sum + value * value, 0));
      const label = shuffleLabels ? GENRES[Math.floor(next() * GENRES.length)] : genre;
      examples.push({ fingerprint: `${index}-${item}`.padEnd(64, "0"), kind: "corrected", primary: label, embedding: raw.map((value) => value / norm), bpm: 120 + index * 4 });
    }
  });
  return examples;
}

test("the exam is high for learnable labels and near chance for random ones", () => {
  const learnable = examGenreClassifier(dataset());
  assert.ok(learnable.anyPercent >= 90, `learnable accuracy ${learnable.anyPercent}`);
  assert.equal(learnable.ready, true);
  const noise = examGenreClassifier(dataset({ shuffleLabels: true }));
  assert.ok(noise.anyPercent <= 60, `random-label accuracy ${noise.anyPercent}`);
  assert.equal(noise.ready, false);
});

test("the personal ranking names the user's own genre in place of the zero-shot list", () => {
  const examples = dataset();
  const model = trainGenreClassifier(examples.slice(1));
  const ranking = personalTop(model, examples[0].embedding, examples[0].bpm);
  assert.equal(ranking.top[0].genre, examples[0].primary);
  assert.equal(ranking.top.length, 3);
  assert.equal(ranking.confidence, "medium");
  assert.equal(personalTop(null, examples[0].embedding, 120), null);
  assert.equal(personalTop(model, [1, 2], 120), null);
});

test("too few labels never switch the classifier on", () => {
  const exam = examGenreClassifier(dataset({ perGenre: 3 }));
  assert.equal(exam.ready, false);
  assert.equal(trainGenreClassifier(dataset({ perGenre: 2 })), null);
});

test("a trusted prediction is automatic, a weak one only a suggestion", () => {
  const examples = dataset({ perGenre: 25 });
  const model = trainGenreClassifier(examples);
  const probe = examples[0];
  assert.equal(predictGenre(model, probe.embedding, probe.bpm)[0].genre, "Deep House");
  const trusted = classifierMatch(model, { ready: true }, probe.embedding, probe.bpm);
  assert.equal(trusted.primary, "Deep House");
  assert.equal(classifierMatch(model, { ready: false }, probe.embedding, probe.bpm).type, "suggestion");
  assert.equal(classifierMatch(model, { ready: true }, new Array(512).fill(0), 0)?.type === "automatic", false);
});

import { genreUncertainty, predictSecondary } from "../src/genre-classifier.js";

// Mains differ in one direction, flavours in another, so each head has something real to learn.
function twoHeadDataset({ perCell = 6, seed = 11 } = {}) {
  const next = random(seed);
  const gauss = () => Array.from({ length: 6 }, next).reduce((sum, value) => sum + value, 0) / 0.7 - 4.28;
  const mains = ["Tech House", "Afro House"].map(() => Array.from({ length: 512 }, gauss));
  const flavours = [["Indie Dance", Array.from({ length: 512 }, gauss)], ["", new Array(512).fill(0)]];
  const examples = [];
  ["Tech House", "Afro House"].forEach((main, mainIndex) => flavours.forEach(([flavour, direction], flavourIndex) => {
    for (let item = 0; item < perCell; item += 1) {
      const raw = mains[mainIndex].map((value, index) => value * 0.1 + direction[index] * 0.1 + gauss() * 0.12);
      const norm = Math.sqrt(raw.reduce((sum, value) => sum + value * value, 0));
      examples.push({ fingerprint: `${mainIndex}${flavourIndex}${item}`.padEnd(64, "0"), kind: "corrected", primary: main, secondary: flavour, embedding: raw.map((value) => value / norm), bpm: 124 });
    }
  }));
  return examples;
}

test("the subgenre has its own head and can also say 'no subgenre'", () => {
  const examples = twoHeadDataset();
  const model = trainGenreClassifier(examples);
  assert.ok(model.secondaryModel, "a subgenre head is trained next to the main one");
  const withFlavour = examples.find((item) => item.secondary === "Indie Dance");
  const without = examples.find((item) => !item.secondary);
  assert.equal(predictSecondary(model, withFlavour.embedding, 124, withFlavour.primary)?.genre, "Indie Dance");
  assert.equal(predictSecondary(model, without.embedding, 124, without.primary), null);
  const match = classifierMatch(model, { ready: true }, withFlavour.embedding, 124);
  assert.equal(match.secondary, "Indie Dance");
  assert.equal(classifierMatch(model, { ready: true }, without.embedding, 124).secondary, "");
});

test("the exam reports how it does on subgenres and which genres it confuses", () => {
  const exam = examGenreClassifier(twoHeadDataset());
  assert.ok(exam.secondaryPercent >= 60, `subgenre accuracy ${exam.secondaryPercent}`);
  assert.ok(Array.isArray(exam.confusions));
  const mixed = examGenreClassifier(dataset({ shuffleLabels: true }));
  assert.ok(mixed.confusions.length > 0 && mixed.confusions[0].count >= 1, "random labels are confused with each other");
});

test("windows that disagree make a track more uncertain", () => {
  const examples = dataset({ perGenre: 20 });
  const model = trainGenreClassifier(examples);
  const [a, b] = [examples[0], examples[25]];
  const steady = genreUncertainty(model, a.embedding, a.bpm, [a.embedding, a.embedding, a.embedding, a.embedding]);
  const torn = genreUncertainty(model, a.embedding, a.bpm, [a.embedding, b.embedding, a.embedding, b.embedding]);
  assert.ok(torn > steady, `torn ${torn} vs steady ${steady}`);
  assert.equal(genreUncertainty(model, null, 120), null);
  const blended = classifierMatch(model, { ready: true }, a.embedding, a.bpm, [a.embedding, a.embedding]);
  assert.equal(blended.primary, "Deep House");
  assert.equal(blended.windowAgreement, 1);
});
