import { aggregateGenrePredictions, chooseAnalysisWindows, downmixChannelsAndResample } from "./audio-analysis.js";
import { GENRE_EMBEDDING_VERSION } from "./genre-learning.js";
import { GENRE_ANALYSIS_TAXONOMY, getGenreFamily } from "./genre-taxonomy.js";
import { runExclusiveModelInference } from "./model-inference-queue.js";
import { resolveWasmThreadCount } from "./compute-resources.js";

const MODEL_ID = "Xenova/clap-htsat-unfused";
const TRANSFORMERS_URL = new URL("./vendor/transformers/transformers.min.js", import.meta.url).href;
const LOCAL_MODEL_PATH = new URL("./models/", import.meta.url).href;
const LOCAL_RUNTIME_PATH = new URL("./vendor/transformers/", import.meta.url);
let classifierPromise;
let audioEmbeddingModelPromise;
let computeMode = "auto";
let computeThreads = 1;
let activeDevice = "";

export function configureGenreComputeMode(mode, threads = computeThreads) {
  const normalized = ["auto", "gpu", "cpu"].includes(mode) ? mode : "auto";
  const normalizedThreads = Math.max(1, Math.min(256, Number.parseInt(threads, 10) || 1));
  if (computeMode === normalized && computeThreads === normalizedThreads) return;
  computeMode = normalized;
  computeThreads = normalizedThreads;
  classifierPromise = null;
  audioEmbeddingModelPromise = null;
  activeDevice = "";
}

export function chooseExecutionDevice(mode, gpuAvailable) {
  if (mode === "gpu" && !gpuAvailable) {
    throw new Error("Режим GPU требует доступный WebGPU-адаптер. Выбери CPU или Авто.");
  }
  return mode !== "cpu" && gpuAvailable ? "webgpu" : "wasm";
}

async function loadClassifier(onProgress) {
  if (!classifierPromise) {
    classifierPromise = (async () => {
      onProgress?.({ status: "runtime", message: "Запускаем встроенную среду модели" });
      const { env, pipeline } = await import(TRANSFORMERS_URL);
      env.useBrowserCache = true;
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = LOCAL_MODEL_PATH;
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.wasmPaths = {
          mjs: new URL("ort-wasm-simd-threaded.jsep.mjs", LOCAL_RUNTIME_PATH),
          wasm: new URL("ort-wasm-simd-threaded.jsep.wasm", LOCAL_RUNTIME_PATH)
        };
        env.backends.onnx.wasm.numThreads = resolveWasmThreadCount(computeThreads, globalThis.crossOriginIsolated);
      }
      const progressCallback = (item) => {
        if (item?.status === "progress" && Number.isFinite(item.progress)) {
          onProgress?.({ status: "model", file: item.file, progress: Math.round(item.progress) });
        } else if (item?.status === "ready") {
          onProgress?.({ status: "model", file: item.file, progress: 100 });
        }
      };
      onProgress?.({ status: "model", message: "Загружаем веса из папки приложения" });
      const createPipeline = (device) => pipeline("zero-shot-audio-classification", MODEL_ID, {
        device,
        dtype: "q8",
        progress_callback: progressCallback
      });
      let gpuAvailable = false;
      if (computeMode !== "cpu" && globalThis.navigator?.gpu?.requestAdapter) {
        try {
          gpuAvailable = Boolean(await globalThis.navigator.gpu.requestAdapter());
        } catch {
          gpuAvailable = false;
        }
      }
      const preferredDevice = chooseExecutionDevice(computeMode, gpuAvailable);
      try {
        onProgress?.({ status: "runtime", provider: preferredDevice, message: preferredDevice === "webgpu" ? "Локальная модель запускается на GPU · WebGPU" : "Локальная модель запускается на CPU · WebAssembly" });
        const classifier = await createPipeline(preferredDevice);
        activeDevice = preferredDevice;
        return classifier;
      } catch (error) {
        if (preferredDevice !== "webgpu" || computeMode === "gpu") {
          if (computeMode === "gpu") throw new Error("Не удалось запустить нейросеть на GPU через WebGPU. CPU fallback отключён: " + error.message);
          throw error;
        }
        onProgress?.({ status: "runtime", provider: "wasm", message: "WebGPU недоступен для этой модели · переключаемся на CPU" });
        const classifier = await createPipeline("wasm");
        activeDevice = "wasm";
        return classifier;
      }
    })().catch((error) => {
      classifierPromise = null;
      throw error;
    });
  }
  return classifierPromise;
}

async function loadAudioEmbeddingModel(onProgress) {
  if (!audioEmbeddingModelPromise) {
    audioEmbeddingModelPromise = (async () => {
      const { ClapAudioModelWithProjection } = await import(TRANSFORMERS_URL);
      if (typeof ClapAudioModelWithProjection?.from_pretrained !== "function") {
        throw new Error("Встроенный runtime не содержит аудио-энкодер CLAP.");
      }
      onProgress?.({ status: "model", message: "Загружаем локальный аудио-отпечаток CLAP" });
      return ClapAudioModelWithProjection.from_pretrained(MODEL_ID, {
        device: activeDevice || "wasm",
        dtype: "q8",
        progress_callback: (item) => {
          if (item?.status === "progress" && Number.isFinite(item.progress)) {
            onProgress?.({ status: "model", file: item.file, progress: Math.round(item.progress) });
          } else if (item?.status === "ready") {
            onProgress?.({ status: "model", file: item.file, progress: 100 });
          }
        }
      });
    })().catch((error) => {
      audioEmbeddingModelPromise = null;
      throw error;
    });
  }
  return audioEmbeddingModelPromise;
}

function averageAudioEmbeddings(tensor) {
  const dimensions = tensor?.dims;
  const values = tensor?.data;
  if (!dimensions?.length || !values?.length) return null;
  const vectorSize = dimensions[dimensions.length - 1];
  const segmentCount = dimensions.length > 1 ? dimensions[0] : 1;
  if (!Number.isInteger(vectorSize) || vectorSize !== 512 || values.length !== vectorSize * segmentCount) return null;
  const vector = new Float64Array(vectorSize);
  for (let segment = 0; segment < segmentCount; segment += 1) {
    const offset = segment * vectorSize;
    for (let index = 0; index < vectorSize; index += 1) {
      vector[index] += Number(values[offset + index]) / segmentCount;
    }
  }
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude < 1e-12) return null;
  return Array.from(vector, (value) => Number((value / magnitude).toFixed(7)));
}

export function getGenreModelInfo() {
  return {
    id: MODEL_ID,
    source: `${LOCAL_MODEL_PATH}${MODEL_ID}/`,
    audioEmbeddingVersion: GENRE_EMBEDDING_VERSION,
    audioEmbeddingWeights: `${LOCAL_MODEL_PATH}${MODEL_ID}/onnx/audio_model_quantized.onnx`,
    runtime: TRANSFORMERS_URL
  };
}

export function suggestSecondaryGenre(top, confidence) {
  const [primary, secondary] = top ?? [];
  const danceFamilies = new Set(["House", "Techno", "Breaks and bass", "Trance", "Disco and groove"]);
  if (!primary || !secondary || confidence === "low") return "";
  if (!danceFamilies.has(getGenreFamily(primary.genre)) || getGenreFamily(primary.genre) !== getGenreFamily(secondary.genre)) return "";
  if (!Number.isFinite(primary.score) || !Number.isFinite(secondary.score) || !Number.isFinite(secondary.votes) || secondary.votes < 2) return "";
  return secondary.score >= primary.score * 0.78 ? secondary.genre : "";
}

async function classifyGenreWindows(windows, sampleRate, classifier, onProgress) {
  const genrePrompts = new Map(GENRE_ANALYSIS_TAXONOMY.map((genre) => [genre.prompt, genre]));
  const prompts = GENRE_ANALYSIS_TAXONOMY.map((genre) => genre.prompt);
  const featureExtractor = classifier.processor?.feature_extractor;
  if (!classifier.tokenizer || !featureExtractor || !classifier.model) {
    throw new Error("Локальный классификатор не предоставляет токенизатор, аудиопроцессор или модель.");
  }
  const modelSampleRate = featureExtractor.config.sampling_rate;
  const textInputs = classifier.tokenizer(prompts, { padding: true, truncation: true });
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  const featureStarted = now();
  const audioInputs = await Promise.all(windows.map(async (audioSamples) => {
    const modelSamples = sampleRate === modelSampleRate
      ? audioSamples
      : downmixChannelsAndResample([audioSamples], sampleRate, audioSamples.length, modelSampleRate);
    return featureExtractor(modelSamples);
  }));
  const featureExtractionMs = Math.round(now() - featureStarted);
  const firstInput = audioInputs[0]?.input_features;
  if (!firstInput?.data?.length || !firstInput?.dims?.length) {
    throw new Error("Аудиопроцессор модели не вернул тензор признаков.");
  }
  const rowSize = firstInput.data.length;
  const batchData = new firstInput.data.constructor(rowSize * audioInputs.length);
  for (let index = 0; index < audioInputs.length; index += 1) {
    const input = audioInputs[index]?.input_features;
    if (!input?.data?.length || input.data.length !== rowSize
      || input.dims?.length !== firstInput.dims.length
      || input.dims.some((dimension, dimensionIndex) => dimension !== firstInput.dims[dimensionIndex])) {
      throw new Error("Аудиофрагменты модели имеют несовместимые размеры.");
    }
    batchData.set(input.data, index * rowSize);
  }
  const batchTensor = new firstInput.constructor(firstInput.type, batchData, [audioInputs.length, ...firstInput.dims.slice(1)]);
  const batchedAudioInputs = { ...audioInputs[0], input_features: batchTensor };
  const segmentLogits = [];
  const inferenceStarted = now();
  let modelCalls = 0;
  let usedBatch = true;
  onProgress?.({ status: "segment", current: 1, total: windows.length });
  try {
    modelCalls += 1;
    const modelOutput = await classifier.model({ ...textInputs, ...batchedAudioInputs });
    const logits = modelOutput.logits_per_audio?.data;
    if (!logits?.length || logits.length !== windows.length * prompts.length) {
      throw new Error("Пакетный запуск модели вернул несовместимый размер оценок.");
    }
    for (let index = 0; index < windows.length; index += 1) {
      segmentLogits.push(logits.subarray(index * prompts.length, (index + 1) * prompts.length));
    }
  } catch (batchError) {
    if (windows.length === 1) throw batchError;
    usedBatch = false;
    for (let index = 0; index < audioInputs.length; index += 1) {
      modelCalls += 1;
      const modelOutput = await classifier.model({ ...textInputs, ...audioInputs[index] });
      const logits = modelOutput.logits_per_audio?.data;
      if (!logits?.length || logits.length !== prompts.length) {
        throw new Error("Модель жанров не вернула оценки для аудиофрагмента.");
      }
      segmentLogits.push(logits);
    }
  }
  const inferenceMs = Math.round(now() - inferenceStarted);
  let embedding = null;
  let embeddingError = "";
  let audioEmbeddingMs = 0;
  try {
    const embeddingModel = classifier.audioEmbeddingModel || await loadAudioEmbeddingModel(onProgress);
    const embeddingStarted = now();
    const embeddingOutput = await embeddingModel(batchedAudioInputs);
    embedding = averageAudioEmbeddings(embeddingOutput.audio_embeds);
    audioEmbeddingMs = Math.round(now() - embeddingStarted);
    if (!embedding) throw new Error("CLAP не вернул вектор размером 512 признаков.");
  } catch (error) {
    embeddingError = error.message || "Не удалось получить аудио-отпечаток CLAP.";
  }
  const segmentPredictions = segmentLogits.map((logits, index) => {
    onProgress?.({ status: "segment", current: index + 1, total: windows.length });
    let maximumLogit = -Infinity;
    for (const logit of logits) maximumLogit = Math.max(maximumLogit, logit);
    const exponentials = Array.from(logits, (logit) => Math.exp(logit - maximumLogit));
    const normalizer = exponentials.reduce((sum, value) => sum + value, 0);
    const scores = [];
    for (let promptIndex = 0; promptIndex < prompts.length; promptIndex += 1) {
      const genre = genrePrompts.get(prompts[promptIndex]);
      if (genre && Number.isFinite(exponentials[promptIndex])) {
        scores.push({ genre: genre.name, score: exponentials[promptIndex] / normalizer });
      }
    }
    return scores.sort((first, second) => second.score - first.score);
  });
  return {
    segmentPredictions,
    embedding,
    embeddingError,
    performance: {
      featureExtractionMs,
      inferenceMs,
      audioEmbeddingMs,
      modelCalls,
      batchSize: usedBatch ? windows.length : 1
    }
  };
}

export async function classifyAudioSamples(mono, sampleRate, onProgress) {
  if (!mono?.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new TypeError("Для определения жанра нужны корректные аудиоданные.");
  }
  const totalStarted = globalThis.performance?.now?.() ?? Date.now();
  const modelLoadStarted = globalThis.performance?.now?.() ?? Date.now();
  const classifier = await loadClassifier(onProgress);
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  const modelLoadMs = Math.round(now() - modelLoadStarted);
  const windows = chooseAnalysisWindows(mono, sampleRate, 10);
  const classification = await runExclusiveModelInference(() => classifyGenreWindows(windows, sampleRate, classifier, onProgress));
  const segmentPredictions = classification.segmentPredictions;

  const aggregate = aggregateGenrePredictions(segmentPredictions);
  return {
    ...aggregate,
    secondaryGenre: suggestSecondaryGenre(aggregate.top, aggregate.confidence),
    embedding: classification.embedding,
    embeddingError: classification.embeddingError,
    performance: {
      ...classification.performance,
      modelLoadMs,
      totalMs: Math.round(now() - totalStarted)
    },
    executionProvider: activeDevice,
    segments: segmentPredictions.map((predictions, index) => ({
      label: ["Открытие", "Середина", "Финал"][index] ?? "Фрагмент",
      top: predictions.slice(0, 3)
    }))
  };
}

export function resetGenreModelForRetry() {
  classifierPromise = null;
  audioEmbeddingModelPromise = null;
}

export const modelInternals = { classifyGenreWindows, averageAudioEmbeddings };
