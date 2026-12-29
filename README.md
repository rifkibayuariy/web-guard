# @rifkibayuariyan/web-guard

[![npm version](https://img.shields.io/npm/v/@rifkibayuariyan/web-guard.svg)](https://www.npmjs.com/package/@rifkibayuariyan/web-guard)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Models on Hugging Face](https://img.shields.io/badge/Hugging%20Face-web--guard--models-yellow)](https://huggingface.co/rifkibayuariyan/web-guard-models)

Client-side SQL Injection (SQLi) and Cross-Site Scripting (XSS) detection SDK for browser applications. Runs entirely in the browser using a distilled `Model2Vec` ONNX encoder on `onnxruntime-web` (WebAssembly or WebGPU) paired with cosine `k`-Nearest Neighbors classification over 3,300 reference HTTP payloads.

> [!IMPORTANT]
> **Defense-in-Depth Notice:** `@rifkibayuariyan/web-guard` is a **client-side screening layer**, not a replacement for server-side security. It provides immediate user feedback and filters automated or opportunistic attack payloads before requests leave the browser, but any client-side check can be bypassed with direct HTTP clients (`curl`, proxies, custom scripts). Always enforce parameterized queries, schema validation, output encoding, and Content Security Policy (CSP) on the backend.

---

## Install

```bash
npm install @rifkibayuariyan/web-guard
```

`onnxruntime-web` (`^1.21.0`) is included as a runtime dependency.

## Quick Start

By default, `WebGuard.init()` downloads model and vector artifacts from [`rifkibayuariyan/web-guard-models`](https://huggingface.co/rifkibayuariyan/web-guard-models) on Hugging Face (which hosts both FP32 and INT8 weights) and caches them persistently in the browser via the Web Cache Storage API (`ai-bouncer-cache-v1`).

```ts
import { WebGuard } from "@rifkibayuariyan/web-guard";

// Recommended production configuration (works out of the box, no modelBaseUrl required)
const guard = await WebGuard.init({
  quantized: true,           // 7.32 MiB per-channel INT8 model (-74.7% vs FP32)
  executionProvider: "wasm", // lowest and most consistent single-input latency
  sensitivity: "low"         // 0.065 cosine distance threshold for auto-blocking
});

const result = await guard.check(userInput);

if (result.isAttack) {
  console.warn(
    `Blocked ${result.label.toUpperCase()} (distance=${result.nearestDistance}, confidence=${(
      result.confidence * 100
    ).toFixed(1)}%)`
  );
}
```

---

## Usage

### 1. Inspect Raw Strings or Structured HTTP Inputs

When given a plain string, `guard.check()` evaluates it across two canonical HTTP contexts (`GET /search?q=...` and `POST /api/comments`) so both query-style SQLi and body-style XSS patterns align with the reference vector space. When given a `RequestInput` object, it runs a single pass using the exact HTTP metadata provided.

```ts
// Plain text input (dual-context evaluation)
const textCheck = await guard.check(searchInput.value);

// Structured HTTP context (single-pass evaluation)
const requestCheck = await guard.check({
  method: "POST",
  path: "/api/comments",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ message: commentText })
});
```

### 2. Protect HTML Forms

`protectForm()` attaches a `submit` listener that scans text-bearing fields (`input`, `textarea`, `select`) while skipping file inputs, buttons, and disabled controls. It returns an `unsubscribe` function to detach the listener cleanly.

```ts
const unprotect = guard.protectForm("#comment-form", {
  onBlocked: ({ field, result }) => {
    statusBanner.textContent = `Input rejected in "${field}" (${result.label}).`;
  },
  onPassed: (form) => {
    form.submit();
  }
});

// Detach when unmounting a component
unprotect();
```

### 3. Intercept Global `window.fetch`

`interceptFetch()` wraps `window.fetch` to inspect outgoing URLs, query strings, headers, and text payloads (`string`, `URLSearchParams`, and `Request` instances via non-destructive `request.clone().text()`). Malicious requests are aborted locally with a `DOMException("...", "AbortError")` before any network packet is sent.

```ts
const restoreFetch = guard.interceptFetch({
  onBlocked: (url, result) => {
    console.error(`Aborted request to ${url}: ${result.label} (dist=${result.nearestDistance})`);
  }
});

// Restore original window.fetch when needed
restoreFetch();
```

### 4. Self-Hosting & Strict CSP Environments

For air-gapped deployments or strict `connect-src` Content Security Policies, host the contents of `models/` and the ONNX Runtime Web `.wasm`/`.mjs` binaries on your own origin:

```ts
const guard = await WebGuard.init({
  modelBaseUrl: "/assets/web-guard-models",
  wasmPaths: "/assets/ort-wasm/",
  quantized: true,
  executionProvider: "wasm",
  sensitivity: "low"
});
```

---

## Configuration & Recommendations

### Options (`WebGuardConfig`)

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `quantized` | `boolean` | `false` | Loads `embedding_model_quant.onnx` (`7.32 MiB`) when `true`, or `embedding_model.onnx` (`28.95 MiB`) when `false`. |
| `executionProvider` | `"auto" \| "webgpu" \| "wasm"` | `"auto"` | `"wasm"` is recommended for production. `"auto"` probes WebGPU and falls back to WASM. `"webgpu"` forces GPU execution and throws if unavailable. |
| `sensitivity` | `"low" \| "medium" \| "strict"` | `"medium"` | Preset cosine distance threshold (`0.065`, `0.08`, or `0.12`). |
| `distanceThreshold` | `number` | Preset value | Explicit cosine distance cutoff overriding `sensitivity`. |
| `modelBaseUrl` | `string` | Hugging Face CDN | Base URL serving `vocab.json`, `tokenizer_config.json`, `labels.json`, `vectors.bin`, and the `.onnx` model. |
| `wasmPaths` | `string \| { wasm?, mjs? }` | jsDelivr CDN | Custom path or URL map for `onnxruntime-web` WebAssembly binaries. |
| `k` | `number` | `5` | Number of nearest neighbors used for distance-weighted voting. |
| `enableCache` | `boolean` | `true` | Persists fetched model artifacts in Browser `CacheStorage` (`ai-bouncer-cache-v1`). |

### Sensitivity Profiles

| Profile | `distanceThreshold` | Recommended Use Case |
| :--- | :---: | :--- |
| `"low"` | `0.065` | **Automated blocking** on forms and `fetch()` interceptors. Minimizes false positives on natural language while catching classic SQLi and XSS vectors. |
| `"medium"` | `0.080` | Balanced threshold for general input validation with user-recoverable error prompts. |
| `"strict"` | `0.120` | **Passive telemetry, warning banners, or logging** where higher recall is preferred over zero false positives. |

---

## Benchmarks

Measured in Chromium (Linux, Vulkan WebGPU enabled) across standard SQLi, XSS, URL-encoded, and natural-language test cases:

| Configuration | ONNX Weight Size | Session Init (Browser) | Dual-Context `check()` Latency | Max Cosine Drift vs FP32 | Classification Agreement |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`INT8 + WASM` (Recommended)** | **7.32 MiB** | **~75 ms** | **4.6 – 5.7 ms** | `0.0003` | **100%** |
| `INT8 + WebGPU` | 7.32 MiB | ~94 ms | 19.3 – 21.1 ms | `0.0003` | 100% |
| `FP32 + WASM` | 28.95 MiB | ~371 ms | 4.6 – 5.7 ms | Baseline | Baseline |
| `FP32 + WebGPU` | 28.95 MiB | ~195 ms | 12.0 – 13.6 ms | `0.0000` | 100% |

**Why `INT8 + WASM` is faster than WebGPU here:** `Model2Vec` is a shallow token-embedding lookup and pooling graph rather than a deep multi-layer Transformer. For batch-size-1 inputs (`[1, 128]` tokens), WebAssembly SIMD executes directly in CPU memory in ~2.3–2.8 ms per pass, whereas WebGPU incurs CPU-to-GPU buffer dispatch and readback overhead that exceeds the kernel compute time. On repeat page loads, `CacheStorage` eliminates all 5 asset network requests (`~89 ms` warm initialization).

---

## How It Works

1. **Canonical HTTP Preprocessing (`src/preprocessor.ts`):** Converts inputs into a structured representation containing HTTP metadata, Shannon entropy buckets, fault-tolerant multi-pass URI decoding (up to 3 layers without throwing on malformed `%` sequences), special-character density, and structural context tokens (`FLAG:*`, used strictly for feature enrichment rather than static regex blocking).
2. **Unigram Trie Tokenization (`src/tokenizer.ts`):** Zero-dependency tokenizer supporting Unicode code points, punctuation isolation, Metaspace (`▁`) prefixing, and longest-prefix Trie matching against a 29,524-token vocabulary (`BigInt64Array` `[1, 128]`).
3. **Serialized ONNX Inference & Per-Channel INT8 (`src/bouncer.ts`, `scripts/quantize.py`):** Runs `Model2Vec` through a module-level async queue (preventing non-reentrant `Session already started` errors in browser runtimes) and L2-normalizes the resulting 256-dimensional vector. INT8 weights use per-channel symmetric quantization (`axis = 1`, scale `[256]`) via standard ONNX opset-14 `DequantizeLinear` for cross-backend accuracy on both WASM and WebGPU WGSL shaders.
4. **Cosine `k`-NN & Platt Scaling (`src/knn.ts`):** Computes exact dot-product similarity against 3,300 L2-normalized reference vectors (`vectors.bin`: 600 `clean` + 150 samples across each of 18 attack categories), applies distance-weighted voting (`k = 5`) and distance thresholding, and calibrates confidence scores via Platt Scaling parameters from `labels.json`.

### Known Limitations

- **Client-side scope:** Cannot protect against attackers calling backend APIs directly outside the browser.
- **Short apostrophe-heavy strings:** Very short single-word inputs containing SQL delimiter characters (for example, surnames such as `O'Connor` submitted alone without surrounding prose) exhibit higher relative symbol density and may fall within the `0.065` threshold. For isolated name fields, prefer soft validation warnings or custom field exclusions rather than hard blocking.
- **Binary payloads:** `protectForm()` ignores `<input type="file">`, and `interceptFetch()` inspects text-serializable bodies (`string`, `URLSearchParams`, JSON/form `Request` clones) rather than `FormData` binary streams.

---

## API Summary

### `WebGuard`

- `WebGuard.init(config?: WebGuardConfig): Promise<WebGuard>` — Initializes (or reconfigures) the singleton instance.
- `WebGuard.getInstance(): WebGuard` — Returns the active initialized instance.
- `WebGuard.reset(): Promise<void>` — Releases the ONNX session, detaches interceptors/listeners, and clears the singleton.
- `WebGuard.clearCache(cacheName?: string): Promise<boolean>` — Deletes cached model assets from `CacheStorage`.
- `guard.check(input: string | RequestInput): Promise<ClassificationResult>` — Classifies a raw string or structured HTTP request.
- `guard.protectForm(selectorOrForm: string | HTMLFormElement, options?: ProtectFormOptions): () => void` — Guards form submissions; returns an unsubscribe callback.
- `guard.interceptFetch(options?: InterceptFetchOptions): () => void` — Wraps `window.fetch`; returns a restore callback.
- `guard.getExecutionProvider(): "webgpu" | "wasm"` — Reports the active ONNX backend verified during session warm-up.
- `guard.dispose(): Promise<void>` — Disposes the instance and releases WebGPU/WASM memory.

For non-singleton usage, import `AiBouncer` directly (`new AiBouncer(options)`).

### `ClassificationResult`

```ts
interface ClassificationResult {
  label: string;                // "clean" | "sqli" | "xss" | ... (19 classes total)
  isAttack: boolean;            // true when label !== "clean" && nearestDistance <= distanceThreshold
  confidence: number;           // Platt-calibrated probability in [0, 1]
  nearestDistance: number;      // Cosine distance to closest reference vector (0 = identical)
  topNeighbors: {
    label: string;
    severity: string;
    distance: number;
  }[];
  votes: Record<string, number>;
  latencyMs?: number;           // End-to-end classification time in milliseconds
  provider?: "webgpu" | "wasm"; // Active execution provider that ran the inference
}
```

---

## Development & Verification

```bash
npm install
npm run build           # Bundles CJS, ESM, and .d.ts/.d.mts declarations into dist/
npm test                # Runs FP32 functional, edge-case, cache, and fetch-interceptor tests
npm run test:quantized  # Runs FP32 vs INT8 parity and cosine-drift assertions
npm run test:all        # Executes full Node.js verification suite
npm run browser-check   # Starts local harness at http://localhost:4173 for real WebGPU/WASM testing
npm run quantize        # Regenerates models/embedding_model_quant.onnx via scripts/quantize.py
```

---

## Attribution & License

- **Upstream Model & Reference Dataset:** The base `Model2Vec` weights (`embedding_model.onnx`), Unigram vocabulary (`vocab.json`), Platt calibration parameters (`labels.json`), and 3,300-vector HTTP payload index (`vectors.bin`) are adapted from [**AiBouncer**](https://huggingface.co/khasinski/ai-bouncer) by **Krzysztof Hasiński** (MIT License). Pre-packaged FP32 and per-channel INT8 artifacts for this SDK are hosted at [`rifkibayuariyan/web-guard-models`](https://huggingface.co/rifkibayuariyan/web-guard-models).
- **SDK License:** Released under the [MIT License](./LICENSE) by Rifki Bayu Ariyanto.
