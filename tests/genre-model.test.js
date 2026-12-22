import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chooseExecutionDevice, getGenreModelInfo, modelInternals, suggestSecondaryGenre } from "../src/genre-model.js";
import { GENRE_ANALYSIS_TAXONOMY } from "../src/genre-taxonomy.js";

test("uses the bundled runtime and local model directory", () => {
  const info = getGenreModelInfo();
  assert.equal(info.id, "Xenova/clap-htsat-unfused");
  assert.match(info.runtime, /vendor\/transformers\/transformers\.min\.js$/);
  assert.match(info.source, /models\/Xenova\/clap-htsat-unfused\/$/);
  assert.doesNotMatch(info.runtime + info.source, /https:\/\//);
});

test("suggests a second electronic style only when nearby labels share a family", () => {
  const predictions = [
    { genre: "Tech House", score: 0.32, votes: 2 },
    { genre: "Indie Dance", score: 0.27, votes: 2 }
  ];
  assert.equal(suggestSecondaryGenre(predictions, "medium"), "Indie Dance");
  assert.equal(suggestSecondaryGenre(predictions, "low"), "");
  assert.equal(suggestSecondaryGenre([
    predictions[0], { genre: "Punk", score: 0.27, votes: 1 }
  ], "high"), "");
  assert.equal(suggestSecondaryGenre([
    predictions[0], { genre: "Indie Dance", score: 0.1, votes: 1 }
  ], "high"), "");
  assert.equal(suggestSecondaryGenre([
    predictions[0], { genre: "Indie Dance", score: 0.27, votes: 1 }
  ], "medium"), "");
});

test("GPU mode requires WebGPU and never silently chooses CPU", () => {
  assert.equal(chooseExecutionDevice("gpu", true), "webgpu");
  assert.throws(() => chooseExecutionDevice("gpu", false), /WebGPU-адаптер/);
  assert.equal(chooseExecutionDevice("auto", false), "wasm");
  assert.equal(chooseExecutionDevice("cpu", true), "wasm");
});

test("batches all audio segments into one local classifier pass", async () => {
  let tokenizationCalls = 0;
  let featureExtractionCalls = 0;
  let modelCalls = 0;
  const logits = [Math.log(.72), Math.log(.18), ...Array.from(
    { length: GENRE_ANALYSIS_TAXONOMY.length - 2 },
    () => Math.log(.1 / (GENRE_ANALYSIS_TAXONOMY.length - 2))
  )];
  const classifier = {
    tokenizer(prompts, options) {
      tokenizationCalls += 1;
      assert.equal(prompts.length, GENRE_ANALYSIS_TAXONOMY.length);
      assert.deepEqual(options, { padding: true, truncation: true });
      return { input_ids: new Int32Array(prompts.length) };
    },
    processor: {
      feature_extractor: Object.assign(async (samples) => {
        featureExtractionCalls += 1;
        assert.ok(samples.length > 3);
        return {
          input_features: new class MockTensor {
            constructor(type, data, dims) {
              this.type = type;
              this.data = data;
              this.dims = dims;
            }
          }("float32", Float32Array.from(samples), [1, 1, 1, samples.length])
        };
      }, { config: { sampling_rate: 48000 } })
    },
    async model(inputs) {
      modelCalls += 1;
      assert.ok(inputs.input_ids);
      assert.equal(inputs.input_features.dims[0], 2);
      assert.equal(inputs.input_features.dims.length, 4);
      assert.equal(inputs.input_features.data.length, inputs.input_features.dims[3] * 2);
      return { logits_per_audio: { data: Float32Array.from([...logits, ...logits]) } };
      },
      audioEmbeddingModel: async (inputs) => ({
        audio_embeds: {
          data: Float32Array.from({ length: inputs.input_features.dims[0] * 512 }, (_, index) => index % 512 === 0 ? 1 : 0),
          dims: [inputs.input_features.dims[0], 512]
        }
      })
  };
  const result = await modelInternals.classifyGenreWindows([
    Float32Array.from([0, .2, -.2]),
    Float32Array.from([.1, -.1, .3])
  ], 11025, classifier);
  assert.equal(tokenizationCalls, 1);
  assert.equal(featureExtractionCalls, 2);
  assert.equal(modelCalls, 1);
  assert.equal(result.segmentPredictions.length, 2);
  assert.equal(result.segmentPredictions[0][0].genre, GENRE_ANALYSIS_TAXONOMY[0].name);
  assert.ok(Math.abs(result.segmentPredictions[0][0].score - .72) < .001);
  assert.equal(result.embedding.length, 512);
  assert.ok(Math.abs(result.embedding[0] - 1) < .000001);
  assert.equal(result.performance.modelCalls, 1);
  assert.equal(result.performance.batchSize, 2);
});

test("falls back to per-segment inference when the runtime rejects a batch", async () => {
  const logits = [Math.log(.72), Math.log(.18), ...Array.from(
    { length: GENRE_ANALYSIS_TAXONOMY.length - 2 },
    () => Math.log(.1 / (GENRE_ANALYSIS_TAXONOMY.length - 2))
  )];
  let modelCalls = 0;
  const classifier = {
    tokenizer: () => ({ input_ids: new Int32Array(GENRE_ANALYSIS_TAXONOMY.length) }),
    processor: {
      feature_extractor: Object.assign(async (samples) => ({
        input_features: new class MockTensor {
          constructor(type, data, dims) {
            this.type = type;
            this.data = data;
            this.dims = dims;
          }
        }("float32", Float32Array.from(samples), [1, 1, 1, samples.length])
      }), { config: { sampling_rate: 48000 } })
    },
    async model(inputs) {
      modelCalls += 1;
      if (inputs.input_features.dims[0] > 1) throw new Error("batch unsupported");
      return { logits_per_audio: { data: Float32Array.from(logits) } };
    },
    audioEmbeddingModel: async () => ({ audio_embeds: { data: Float32Array.from({ length: 512 }, (_, index) => index === 0 ? 1 : 0), dims: [1, 512] } })
  };
  const result = await modelInternals.classifyGenreWindows([
    Float32Array.from([0, .2, -.2]),
    Float32Array.from([.1, -.1, .3])
  ], 11025, classifier);
  assert.equal(modelCalls, 3);
  assert.equal(result.performance.batchSize, 1);
  assert.equal(result.performance.modelCalls, 3);
  assert.equal(result.segmentPredictions.length, 2);
});

test("bundled runtime and model files match the local manifest", () => {
  const sourceUrl = new URL("../src/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("../src/local-model-manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.model.dtype, "q8");
  assert.ok(Object.hasOwn(manifest.files, "models/Xenova/clap-htsat-unfused/onnx/model_quantized.onnx"));
  assert.equal(manifest.model.audioEmbeddingDimensions, 512);
  assert.ok(Object.hasOwn(manifest.files, "models/Xenova/clap-htsat-unfused/onnx/audio_model_quantized.onnx"));
  for (const [relativePath, entry] of Object.entries(manifest.files)) {
    const assetPath = fileURLToPath(new URL(relativePath, sourceUrl));
    assert.equal(statSync(assetPath).size, entry.bytes, relativePath);
  }
});
