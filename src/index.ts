/**
 * WebGuard SDK - Client-Side In-Browser SQLi & XSS Detection
 * Powered by Model2Vec ONNX, WebGPU/WASM, and k-NN
 */

// High-Level "Plug & Protect" API (Recommended for most users)
export {
  WebGuard,
  type WebGuardConfig,
  type SensitivityLevel,
  type BlockedFormEvent,
  type ProtectFormOptions,
  type InterceptFetchOptions
} from "./guard";

// Low-Level Core Engine & Internals
export {
  AiBouncer,
  type AiBouncerOptions,
  type ExecutionProviderOption,
  type ActiveExecutionProvider,
  type WasmPathsConfig,
  DEFAULT_MODEL_CDN
} from "./bouncer";

export {
  type RequestInput,
  requestToText,
  calculateEntropy,
  safeDecodeUri,
  detectEncodingDepth,
  specialCharDensity
} from "./preprocessor";

export {
  Model2VecTokenizer,
  type TokenizerConfig
} from "./tokenizer";

export {
  KnnClassifier,
  type ClassificationResult,
  type NeighborResult
} from "./knn";

export {
  AssetCache,
  DEFAULT_CACHE_NAME
} from "./cache";
