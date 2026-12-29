/**
 * Main AiBouncer Client-Side Engine
 * Orchestrates Preprocessor, Tokenizer, ONNX Runtime Web (WebGPU/WASM), and k-NN Engine
 */

import * as ort from "onnxruntime-web";
import { requestToText, RequestInput } from "./preprocessor";
import { Model2VecTokenizer } from "./tokenizer";
import { KnnClassifier, ClassificationResult } from "./knn";
import { AssetCache } from "./cache";

export const DEFAULT_MODEL_CDN = "https://huggingface.co/rifkibayuariyan/web-guard-models/resolve/main";

/**
 * Browser ONNX Runtime Web (WASM / JSEP WebGPU) uses a non-reentrant module lock
 * and throws `Error("Session already started")` if two `session.run()` or session lifecycle
 * calls overlap concurrently. Serialize all ORT session operations through a shared queue.
 */
let ortExecutionChain: Promise<unknown> = Promise.resolve();

function enqueueOrtTask<T>(task: () => Promise<T>): Promise<T> {
  const next = ortExecutionChain.then(task, task);
  ortExecutionChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export type ExecutionProviderOption = "auto" | "webgpu" | "wasm";
export type ActiveExecutionProvider = "webgpu" | "wasm";
export type WasmPathsConfig = string | { wasm?: string | URL; mjs?: string | URL };

export interface AiBouncerOptions {
  /**
   * Base URL where model files are hosted.
   * Defaults to HuggingFace CDN: "https://huggingface.co/rifkibayuariyan/web-guard-models/resolve/main"
   */
  modelBaseUrl?: string;
  /**
   * Use INT8 quantized model filename (embedding_model_quant.onnx).
   * Default: false
   */
  quantized?: boolean;
  /**
   * Execution provider selection:
   * - "auto" (default): tries WebGPU exclusively first, falls back cleanly to WASM if unavailable/unsupported
   * - "webgpu": forces WebGPU exclusively (throws if WebGPU adapter or kernel fails; no silent fallback)
   * - "wasm": forces WebAssembly CPU backend exclusively
   */
  executionProvider?: ExecutionProviderOption;
  /**
   * Optional override for ONNX Runtime Web WASM binary directory or file paths (`ort.env.wasm.wasmPaths`).
   * Useful for self-hosting `.wasm`/`.mjs` assets in Vite, Next.js, or offline benchmarks.
   */
  wasmPaths?: WasmPathsConfig;
  /**
   * Number of nearest neighbors to consider (default: 5)
   */
  k?: number;
  /**
   * Threshold distance: if nearest distance exceeds this, treat as clean.
   * Default: 0.20
   */
  distanceThreshold?: number;
  /**
   * Enable in-browser persistent caching via Cache API (default: true)
   */
  enableCache?: boolean;
}

interface ResolvedAiBouncerOptions {
  modelBaseUrl: string;
  quantized: boolean;
  executionProvider: ExecutionProviderOption;
  wasmPaths?: WasmPathsConfig;
  k: number;
  distanceThreshold: number;
  enableCache: boolean;
}

export class AiBouncer {
  private options: ResolvedAiBouncerOptions;
  private session: ort.InferenceSession | null = null;
  private tokenizer: Model2VecTokenizer | null = null;
  private classifier: KnnClassifier | null = null;
  private cache: AssetCache;
  private activeProvider: ActiveExecutionProvider = "wasm";
  private isReady = false;

  constructor(options: AiBouncerOptions = {}) {
    const rawBase = options.modelBaseUrl?.trim();
    this.options = {
      modelBaseUrl: rawBase && rawBase.length > 0 ? rawBase : DEFAULT_MODEL_CDN,
      quantized: options.quantized ?? false,
      executionProvider: options.executionProvider ?? "auto",
      wasmPaths: options.wasmPaths,
      k: options.k ?? 5,
      distanceThreshold: options.distanceThreshold ?? 0.20,
      enableCache: options.enableCache ?? true
    };
    this.cache = new AssetCache();
  }

  private configureWasmEnvironment(): void {
    const isNode =
      typeof process !== "undefined" &&
      typeof process.versions !== "undefined" &&
      Boolean(process.versions.node);

    if (this.options.wasmPaths !== undefined) {
      ort.env.wasm.wasmPaths = this.options.wasmPaths;
      return;
    }

    // In browser bundler environments (Vite / Next.js / Webpack), default relative chunk resolution
    // often fails unless wasmPaths points to a valid directory or CDN.
    if (!isNode && typeof window !== "undefined" && !ort.env.wasm.wasmPaths) {
      const ortVersion = ort.env.versions?.web || "1.21.0";
      ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ortVersion}/dist/`;
    }
  }

  private async hasWebGpuAdapter(): Promise<boolean> {
    if (typeof navigator === "undefined" || !("gpu" in navigator)) {
      return false;
    }
    const gpu = (
      navigator as Navigator & {
        gpu?: { requestAdapter?: (options?: { powerPreference?: string }) => Promise<unknown> };
      }
    ).gpu;
    if (!gpu || typeof gpu.requestAdapter !== "function") {
      return false;
    }
    try {
      const adapter =
        (await gpu.requestAdapter({ powerPreference: "high-performance" })) ??
        (await gpu.requestAdapter());
      return Boolean(adapter);
    } catch {
      return false;
    }
  }

  private async createAndVerifySession(
    onnxBytes: Uint8Array,
    provider: ActiveExecutionProvider
  ): Promise<ort.InferenceSession> {
    return enqueueOrtTask(async () => {
      const session = await ort.InferenceSession.create(onnxBytes, {
        executionProviders: [provider]
      });

      try {
        // Run a 1-pass warm-up to force lazy WGSL shader / WASM kernel compilation
        // and verify operator compatibility on the selected execution provider.
        const seqLen = this.tokenizer?.maxLength ?? 128;
        const warmTokens = new BigInt64Array(seqLen);
        const warmMask = new BigInt64Array(seqLen);
        warmMask[0] = 1n;

        await session.run({
          token_ids: new ort.Tensor("int64", warmTokens, [1, seqLen]),
          attention_mask: new ort.Tensor("int64", warmMask, [1, seqLen])
        });

        return session;
      } catch (err) {
        await session.release().catch(() => {});
        throw err;
      }
    });
  }

  /**
   * Initializes the engine by loading model assets and spinning up the ONNX inference session.
   */
  public async init(): Promise<void> {
    if (this.isReady) return;

    this.configureWasmEnvironment();

    const base = this.options.modelBaseUrl.replace(/\/+$/, "");
    const onnxModelName = this.options.quantized
      ? "embedding_model_quant.onnx"
      : "embedding_model.onnx";

    // 1. Fetch metadata, vocab, and ONNX binary in parallel
    const [vocab, tokenizerConfig, labelsData, vectorsBuffer, onnxBuffer] = await Promise.all([
      this.fetchAsset(`${base}/vocab.json`, "json"),
      this.fetchAsset(`${base}/tokenizer_config.json`, "json"),
      this.fetchAsset(`${base}/labels.json`, "json"),
      this.fetchAsset(`${base}/vectors.bin`, "arrayBuffer"),
      this.fetchAsset(`${base}/${onnxModelName}`, "arrayBuffer")
    ]);

    // 2. Initialize Tokenizer & k-NN Engine
    this.tokenizer = new Model2VecTokenizer(vocab, tokenizerConfig);
    this.classifier = new KnnClassifier({
      vectors: new Float32Array(vectorsBuffer),
      labels: labelsData.labels,
      severities: labelsData.severities,
      numVectors: labelsData.num_vectors,
      dim: labelsData.dim || 256,
      plattA: labelsData.calibration?.A ?? -2.207311,
      plattB: labelsData.calibration?.B ?? 4.805241,
      k: this.options.k,
      distanceThreshold: this.options.distanceThreshold
    });

    // 3. Initialize ONNX Runtime Session strictly according to requested executionProvider
    const onnxBytes = new Uint8Array(onnxBuffer);
    const requested = this.options.executionProvider;

    if (requested === "wasm") {
      this.session = await this.createAndVerifySession(onnxBytes, "wasm");
      this.activeProvider = "wasm";
    } else if (requested === "webgpu") {
      if (typeof navigator === "undefined" || !("gpu" in navigator)) {
        throw new Error(
          "[AiBouncer] Forced WebGPU execution failed: navigator.gpu is not available in this environment."
        );
      }
      const adapterAvailable = await this.hasWebGpuAdapter();
      if (!adapterAvailable) {
        throw new Error(
          "[AiBouncer] Forced WebGPU execution failed: navigator.gpu.requestAdapter() returned null."
        );
      }
      // Strictly ["webgpu"] without WASM fallback so benchmarks never silently run on WASM
      this.session = await this.createAndVerifySession(onnxBytes, "webgpu");
      this.activeProvider = "webgpu";
    } else {
      // "auto" mode: try exclusive WebGPU first if adapter exists, fallback cleanly to WASM
      const adapterAvailable = await this.hasWebGpuAdapter();
      if (adapterAvailable) {
        try {
          this.session = await this.createAndVerifySession(onnxBytes, "webgpu");
          this.activeProvider = "webgpu";
        } catch (err) {
          console.warn("[AiBouncer] WebGPU initialization failed in 'auto' mode, falling back to WASM:", err);
          this.session = await this.createAndVerifySession(onnxBytes, "wasm");
          this.activeProvider = "wasm";
        }
      } else {
        this.session = await this.createAndVerifySession(onnxBytes, "wasm");
        this.activeProvider = "wasm";
      }
    }

    this.isReady = true;
  }

  /**
   * Classify an input request or payload string.
   */
  public async classify(input: RequestInput | string): Promise<ClassificationResult> {
    if (!this.isReady || !this.session || !this.tokenizer || !this.classifier) {
      throw new Error("[AiBouncer] SDK is not initialized. Please call await bouncer.init() first.");
    }

    const startTime = performance.now();

    // 1. Feature Extraction & Canonicalization
    const reqInput: RequestInput = typeof input === "string" ? { body: input } : input;
    const requestText = requestToText(reqInput);

    // 2. Tokenization
    const { tokenIds, attentionMask } = this.tokenizer.tokenize(requestText);

    // 3. ONNX Model Inference (serialized via enqueueOrtTask to prevent browser ORT "Session already started")
    const session = this.session;
    const maxLen = this.tokenizer.maxLength;
    const output = await enqueueOrtTask(async () => {
      if (!this.isReady || this.session !== session) {
        throw new Error("[AiBouncer] Session was disposed while inference was queued.");
      }
      const inputTensors = {
        token_ids: new ort.Tensor("int64", tokenIds, [1, maxLen]),
        attention_mask: new ort.Tensor("int64", attentionMask, [1, maxLen])
      };
      return session.run(inputTensors);
    });
    const outputTensor = output[Object.keys(output)[0]];
    const rawVector = outputTensor.data as Float32Array;

    // 4. L2 Normalization of the query embedding vector
    const dim = 256;
    let norm = 0.0;
    for (let i = 0; i < dim; i++) {
      norm += rawVector[i] * rawVector[i];
    }
    norm = Math.sqrt(norm);

    const queryEmbedding = new Float32Array(dim);
    if (norm > 1e-8) {
      for (let i = 0; i < dim; i++) {
        queryEmbedding[i] = rawVector[i] / norm;
      }
    }

    // 5. k-NN Search & Platt Scaling
    const result = this.classifier.search(queryEmbedding, this.options.k);
    const endTime = performance.now();

    result.latencyMs = Number((endTime - startTime).toFixed(2));
    result.provider = this.activeProvider;
    return result;
  }

  public getActiveProvider(): ActiveExecutionProvider {
    return this.activeProvider;
  }

  public isInitialized(): boolean {
    return this.isReady;
  }

  /**
   * Releases the underlying ONNX Runtime session (WebGPU buffers / WASM heap) and resets state.
   */
  public async dispose(): Promise<void> {
    this.isReady = false;
    const sessionToRelease = this.session;
    this.session = null;
    this.tokenizer = null;
    this.classifier = null;

    if (sessionToRelease) {
      await enqueueOrtTask(async () => {
        try {
          await sessionToRelease.release();
        } catch {
          // Ignore errors if session was already released
        }
      });
    }
  }

  /**
   * Clears cached model & vector assets from Browser Cache Storage (`ai-bouncer-cache-v1`).
   */
  public async clearCache(): Promise<boolean> {
    return this.cache.clearCache();
  }

  /**
   * Lists URLs currently stored in Browser Cache Storage (`ai-bouncer-cache-v1`).
   */
  public async getCachedUrls(): Promise<string[]> {
    return this.cache.getCachedUrls();
  }

  private async fetchAsset(url: string, type: "json" | "arrayBuffer"): Promise<any> {
    if (this.options.enableCache) {
      return this.cache.fetchWithCache(url, type);
    }
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`.trim());
    }
    return type === "json" ? res.json() : res.arrayBuffer();
  }
}
