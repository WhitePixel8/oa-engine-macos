// Personal genre classifier trained only on the user's own labels, over CLAP audio embeddings (+ tempo).
// Two separate heads, because "what is the skeleton of the track" and "what flavour does it have" are different questions:
//   primary   - the main genre (hard label);
//   secondary - the subgenre, with an explicit "no subgenre" class so it can also say "none".
// With ~300 labels there are ~120 distinct (main, sub) pairs but only ~40 mains and ~40 subs, so each head has far more examples per class.
// At prediction time the whole-track embedding and the embeddings of several windows of the track are blended.
const EMBEDDING_SIZE = 512;
const FEATURE_SIZE = EMBEDDING_SIZE + 2;
const MIN_PER_CLASS = 3;
const MAX_PER_CLASS = 120;
const FOLDS = 5;
const WINDOW_SHARE = 0.5;
const SECONDARY_MIN_PROBABILITY = 0.4;
export const TRUST_MIN_SAMPLES = 30;
export const TRUST_MIN_ACCURACY = 70;
export const AUTO_MIN_PROBABILITY = 0.7;
export const SUGGEST_MIN_PROBABILITY = 0.45;

function key(value) {
  return String(value ?? "").trim().toLocaleLowerCase();
}

function hash(text) {
  let value = 0;
  for (let index = 0; index < text.length; index += 1) value = (value * 31 + text.charCodeAt(index)) >>> 0;
  return value;
}

const validEmbedding = (embedding) => embedding?.length === EMBEDDING_SIZE && Array.from(embedding).every(Number.isFinite);

export function userGenreExamples(examples) {
  return (examples ?? []).filter((example) => ["corrected", "accepted"].includes(example?.kind) && example.primary && validEmbedding(example.embedding));
}

function featureRow(embedding, bpm, mean) {
  const row = new Float64Array(FEATURE_SIZE);
  let norm = 0;
  for (let index = 0; index < EMBEDDING_SIZE; index += 1) {
    row[index] = Number(embedding[index]) - mean[index];
    norm += row[index] * row[index];
  }
  const scale = norm > 0 ? 10 / Math.sqrt(norm) : 0;
  for (let index = 0; index < EMBEDDING_SIZE; index += 1) row[index] *= scale;
  const tempo = Number(bpm);
  if (Number.isFinite(tempo) && tempo >= 40 && tempo <= 260) {
    row[EMBEDDING_SIZE] = Math.max(-3, Math.min(3, (tempo - 124) / 12));
    row[EMBEDDING_SIZE + 1] = 1;
  }
  return row;
}

function softmax(logits) {
  const top = Math.max(...logits);
  const exps = logits.map((value) => Math.exp(value - top));
  const total = exps.reduce((sum, value) => sum + value, 0);
  return exps.map((value) => value / total);
}

// One softmax-regression head. `labelOf` gives the class key of an example ("" is a legitimate class: "no subgenre").
function trainHead(usable, labelOf, { epochs = 120, learningRate = 0.05, l2 = 0.0005, displayOf = (example) => labelOf(example) } = {}) {
  const counts = new Map();
  for (const example of usable) counts.set(labelOf(example), (counts.get(labelOf(example)) ?? 0) + 1);
  const classes = Array.from(counts).filter(([, count]) => count >= MIN_PER_CLASS).map(([name]) => name).sort();
  if (classes.length < 2) return null;
  const labels = new Map();
  const taken = new Map();
  const rows = usable
    .filter((example) => classes.includes(labelOf(example)))
    .sort((first, second) => hash(first.fingerprint ?? "") - hash(second.fingerprint ?? ""))
    .filter((example) => {
      const used = taken.get(labelOf(example)) ?? 0;
      taken.set(labelOf(example), used + 1);
      return used < MAX_PER_CLASS;
    });
  for (const example of rows) if (!labels.has(labelOf(example))) labels.set(labelOf(example), displayOf(example));
  const mean = new Float64Array(EMBEDDING_SIZE);
  for (const example of rows) for (let index = 0; index < EMBEDDING_SIZE; index += 1) mean[index] += Number(example.embedding[index]) / rows.length;
  const inputs = rows.map((example) => featureRow(example.embedding, example.bpm, mean));
  const targets = rows.map((example) => classes.indexOf(labelOf(example)));
  const weights = classes.map(() => new Float64Array(FEATURE_SIZE));
  const bias = new Float64Array(classes.length);
  for (let epoch = 0; epoch < epochs; epoch += 1) {
    const gradients = classes.map(() => new Float64Array(FEATURE_SIZE));
    const biasGradient = new Float64Array(classes.length);
    for (let row = 0; row < inputs.length; row += 1) {
      const x = inputs[row];
      const probabilities = softmax(classes.map((_, c) => {
        let sum = bias[c];
        const w = weights[c];
        for (let index = 0; index < FEATURE_SIZE; index += 1) sum += w[index] * x[index];
        return sum;
      }));
      for (let c = 0; c < classes.length; c += 1) {
        const error = probabilities[c] - (targets[row] === c ? 1 : 0);
        biasGradient[c] += error;
        const g = gradients[c];
        for (let index = 0; index < FEATURE_SIZE; index += 1) g[index] += error * x[index];
      }
    }
    for (let c = 0; c < classes.length; c += 1) {
      bias[c] -= learningRate * biasGradient[c] / inputs.length;
      for (let index = 0; index < FEATURE_SIZE; index += 1) {
        weights[c][index] -= learningRate * (gradients[c][index] / inputs.length + l2 * weights[c][index]);
      }
    }
  }
  return { classes, labels, mean, weights, bias, sampleSize: rows.length };
}

export function trainGenreClassifier(examples, options = {}) {
  const usable = userGenreExamples(examples);
  const primary = trainHead(usable, (example) => key(example.primary), { ...options, displayOf: (example) => example.primary });
  if (!primary) return null;
  const secondary = trainHead(usable, (example) => (key(example.secondary) === key(example.primary) ? "" : key(example.secondary)), {
    ...options, displayOf: (example) => (key(example.secondary) === key(example.primary) ? "" : example.secondary ?? "")
  });
  return { ...primary, secondaryModel: secondary };
}

function probabilitiesOf(head, embedding, bpm) {
  const x = featureRow(embedding, bpm, head.mean);
  return softmax(head.classes.map((_, c) => {
    let sum = head.bias[c];
    for (let index = 0; index < FEATURE_SIZE; index += 1) sum += head.weights[c][index] * x[index];
    return sum;
  }));
}

function rank(head, probabilities) {
  return head.classes
    .map((name, c) => ({ genre: head.labels.get(name), probability: probabilities[c] }))
    .sort((first, second) => second.probability - first.probability);
}

// The whole-track embedding and the windows of the track vote together: a flavour that shows in the drops counts,
// and when the windows disagree about the genre the track is flagged as uncertain (`agreement`).
function blendedProbabilities(head, embedding, bpm, windows) {
  const whole = probabilitiesOf(head, embedding, bpm);
  const usable = (windows ?? []).filter(validEmbedding);
  if (!usable.length) return { probabilities: whole, agreement: 1 };
  const average = new Float64Array(head.classes.length);
  const wins = new Array(head.classes.length).fill(0);
  for (const window of usable) {
    const probabilities = probabilitiesOf(head, window, bpm);
    probabilities.forEach((value, c) => { average[c] += value / usable.length; });
    wins[probabilities.indexOf(Math.max(...probabilities))] += 1;
  }
  const blended = Array.from(whole, (value, c) => (1 - WINDOW_SHARE) * value + WINDOW_SHARE * average[c]);
  return { probabilities: blended, agreement: Math.max(...wins) / usable.length };
}

export function predictGenre(model, embedding, bpm, windows = null) {
  if (!model || !validEmbedding(embedding)) return [];
  return rank(model, blendedProbabilities(model, embedding, bpm, windows).probabilities);
}

// Subgenre: the head's best non-empty class, offered only when it is clearly more likely than "no subgenre".
export function predictSecondary(model, embedding, bpm, primary = "", windows = null, minProbability = SECONDARY_MIN_PROBABILITY) {
  const head = model?.secondaryModel;
  if (!head || !validEmbedding(embedding)) return null;
  const ranked = rank(head, blendedProbabilities(head, embedding, bpm, windows).probabilities);
  const none = ranked.find((item) => !item.genre)?.probability ?? 0;
  const best = ranked.find((item) => item.genre && key(item.genre) !== key(primary));
  return best && best.probability >= minProbability && best.probability > none * 0.9 ? best : null;
}

// 0..1, higher = the model is less sure (close top two genres or windows pulling in different directions); null without an embedding.
export function genreUncertainty(model, embedding, bpm, windows = null) {
  if (!model || !validEmbedding(embedding)) return null;
  const { probabilities, agreement } = blendedProbabilities(model, embedding, bpm, windows);
  const [first, second] = rank(model, probabilities);
  return Math.min(1, 1 - (first.probability - (second?.probability ?? 0)) + (1 - agreement) * 0.3);
}

// The "exam": every label is predicted by a model that never saw it (5-fold cross-validation, deterministic).
export function examGenreClassifier(examples) {
  const usable = userGenreExamples(examples);
  const empty = { sampleSize: usable.length, tested: 0, classCount: 0, exactPercent: null, anyPercent: null, top2Percent: null, secondaryPercent: null, secondaryFalsePercent: null, confusions: [], ready: false };
  if (usable.length < 12) return empty;
  let tested = 0;
  let exact = 0;
  let any = 0;
  let top2 = 0;
  let withSecondary = 0;
  let secondaryRight = 0;
  let withoutSecondary = 0;
  let secondaryWrong = 0;
  const confusions = new Map();
  const classNames = new Set();
  for (let fold = 0; fold < FOLDS; fold += 1) {
    const train = usable.filter((example) => hash(example.fingerprint ?? "") % FOLDS !== fold);
    const exam = usable.filter((example) => hash(example.fingerprint ?? "") % FOLDS === fold);
    const model = trainGenreClassifier(train, { epochs: 60 });
    if (!model) continue;
    model.classes.forEach((name) => classNames.add(name));
    for (const example of exam) {
      if (!model.classes.includes(key(example.primary))) continue;
      const ranked = predictGenre(model, example.embedding, example.bpm);
      tested += 1;
      const names = [key(example.primary), key(example.secondary)].filter(Boolean);
      if (key(ranked[0].genre) === key(example.primary)) exact += 1;
      else {
        const pair = ranked[0].genre + " → " + example.primary;
        confusions.set(pair, { predicted: ranked[0].genre, actual: example.primary, count: (confusions.get(pair)?.count ?? 0) + 1 });
      }
      if (names.includes(key(ranked[0].genre))) any += 1;
      if (ranked.slice(0, 2).some((item) => key(item.genre) === key(example.primary))) top2 += 1;
      if (model.secondaryModel) {
        const proposed = predictSecondary(model, example.embedding, example.bpm, example.primary);
        if (key(example.secondary) && key(example.secondary) !== key(example.primary)) {
          withSecondary += 1;
          if (proposed && key(proposed.genre) === key(example.secondary)) secondaryRight += 1;
        } else {
          withoutSecondary += 1;
          if (proposed) secondaryWrong += 1;
        }
      }
    }
  }
  if (!tested) return empty;
  const percent = (count, total = tested) => (total ? Math.round((count / total) * 100) : null);
  const result = {
    sampleSize: usable.length, tested, classCount: classNames.size, exactPercent: percent(exact), anyPercent: percent(any), top2Percent: percent(top2),
    secondaryPercent: percent(secondaryRight, withSecondary), secondaryFalsePercent: percent(secondaryWrong, withoutSecondary),
    confusions: Array.from(confusions.values()).sort((first, second) => second.count - first.count).slice(0, 8)
  };
  return { ...result, ready: tested >= TRUST_MIN_SAMPLES && result.anyPercent >= TRUST_MIN_ACCURACY };
}

// The track's genres as the user's own labels see them, in place of the zero-shot list: measured on 521 labelled tracks the plain
// zero-shot first genre was the main or sub genre 3.6% of the time (family 20%, "Baile funk" first on 87), this ranking 43% (family 91%),
// and 59% where its first genre reaches SUGGEST_MIN_PROBABILITY.
export function personalTop(model, embedding, bpm, windows = null) {
  if (!model || !validEmbedding(embedding)) return null;
  const ranked = predictGenre(model, embedding, bpm, windows).slice(0, 3);
  if (!ranked.length) return null;
  return {
    top: ranked.map((item, index) => ({ genre: item.genre, score: Number(item.probability.toFixed(4)), votes: index ? 1 : 3 })),
    secondaryGenre: model.secondaryModel ? predictSecondary(model, embedding, bpm, ranked[0].genre, windows)?.genre ?? "" : "",
    confidence: ranked[0].probability >= SUGGEST_MIN_PROBABILITY ? "medium" : "low"
  };
}

export function classifierMatch(model, exam, embedding, bpm, windows = null) {
  if (!model || !validEmbedding(embedding)) return null;
  const { probabilities, agreement } = blendedProbabilities(model, embedding, bpm, windows);
  const [first, second] = rank(model, probabilities);
  if (!first || first.probability < SUGGEST_MIN_PROBABILITY) return null;
  const proposed = model.secondaryModel ? predictSecondary(model, embedding, bpm, first.genre, windows) : null;
  // Without a trained subgenre head the second most likely genre stands in for it (the old behaviour).
  const secondary = model.secondaryModel ? proposed?.genre ?? ""
    : second && second.probability >= first.probability * 0.6 && second.probability >= 0.2 ? second.genre : "";
  const automatic = Boolean(exam?.ready) && first.probability >= AUTO_MIN_PROBABILITY;
  return {
    type: automatic ? "automatic" : "suggestion",
    primary: first.genre,
    secondary,
    count: model.sampleSize,
    correctedCount: model.sampleSize,
    similarity: Number(first.probability.toFixed(3)),
    agreement: Number(first.probability.toFixed(3)),
    windowAgreement: Number(agreement.toFixed(2)),
    margin: Number(((first.probability - (second?.probability ?? 0)) / first.probability).toFixed(3)),
    confidence: automatic ? "medium" : "low",
    source: "classifier"
  };
}
