/**
 * WebGuard - High-Level Plug & Protect API
 * One-liner protection for Frontend Web Applications (Forms, Global Fetch, Direct Strings)
 */

import {
  AiBouncer,
  AiBouncerOptions,
  ActiveExecutionProvider
} from "./bouncer";
import { AssetCache } from "./cache";
import { ClassificationResult } from "./knn";
import { RequestInput } from "./preprocessor";

export type SensitivityLevel = "low" | "medium" | "strict";

export interface WebGuardConfig extends AiBouncerOptions {
  /**
   * Detection sensitivity preset:
   * - "low": Distance threshold 0.065 (low false-positive mode while catching classic SQLi/XSS)
   * - "medium": Distance threshold 0.08 (balanced protection, default)
   * - "strict": Distance threshold 0.12 (strictest monitoring)
   */
  sensitivity?: SensitivityLevel;
}

export interface BlockedFormEvent {
  form: HTMLFormElement;
  field: string;
  value: string;
  result: ClassificationResult;
}

export interface ProtectFormOptions {
  /**
   * Callback fired when an input field triggers attack detection. Form submission is halted.
   */
  onBlocked?: (event: BlockedFormEvent) => void;
  /**
   * Callback fired when all form inputs are verified clean.
   */
  onPassed?: (form: HTMLFormElement) => void;
}

export interface InterceptFetchOptions {
  /**
   * Callback fired when a fetch request is intercepted and aborted due to malicious payload.
   */
  onBlocked?: (url: string, result: ClassificationResult) => void;
}

function serializeConfigKey(config: WebGuardConfig): string {
  return JSON.stringify({
    modelBaseUrl: config.modelBaseUrl ?? "",
    quantized: config.quantized ?? false,
    executionProvider: config.executionProvider ?? "auto",
    wasmPaths: config.wasmPaths ?? "",
    k: config.k ?? 5,
    sensitivity: config.sensitivity ?? "medium",
    distanceThreshold: config.distanceThreshold ?? null,
    enableCache: config.enableCache ?? true
  });
}

export class WebGuard {
  private static instance: WebGuard | null = null;
  private bouncer: AiBouncer;
  private configKey: string;
  private cleanupCallbacks: Set<() => void> = new Set();
  private restoreFetchFn: (() => void) | null = null;

  private constructor(options: WebGuardConfig = {}) {
    const distanceThreshold =
      options.distanceThreshold ??
      (options.sensitivity === "low" ? 0.065 : options.sensitivity === "strict" ? 0.12 : 0.08);

    this.configKey = serializeConfigKey(options);
    this.bouncer = new AiBouncer({
      ...options,
      distanceThreshold
    });
  }

  /**
   * Initialize WebGuard singleton instance.
   * If called again with a different configuration, cleanly disposes the previous ONNX session
   * before initializing the new configuration (preventing memory leaks during benchmarks).
   */
  public static async init(config: WebGuardConfig = {}): Promise<WebGuard> {
    if (WebGuard.instance) {
      const hasExplicitConfig = Object.keys(config).length > 0;
      if (hasExplicitConfig && WebGuard.instance.configKey !== serializeConfigKey(config)) {
        await WebGuard.reset();
      }
    }

    if (!WebGuard.instance) {
      WebGuard.instance = new WebGuard(config);
    }

    try {
      await WebGuard.instance.bouncer.init();
      return WebGuard.instance;
    } catch (err) {
      // Ensure failed initialization does not leave a broken singleton cached
      await WebGuard.reset();
      throw err;
    }
  }

  /**
   * Get the active singleton instance.
   */
  public static getInstance(): WebGuard {
    if (!WebGuard.instance) {
      throw new Error("[WebGuard] Instance not created yet. Call await WebGuard.init() first.");
    }
    return WebGuard.instance;
  }

  /**
   * Asynchronously disposes the active singleton and releases ONNX WebGPU/WASM memory.
   */
  public static async reset(): Promise<void> {
    if (WebGuard.instance) {
      const current = WebGuard.instance;
      WebGuard.instance = null;
      await current.dispose();
    }
  }

  /**
   * Synchronous reset helper (kept for backward compatibility; triggers async session disposal).
   */
  public static resetInstance(): void {
    if (WebGuard.instance) {
      const current = WebGuard.instance;
      WebGuard.instance = null;
      void current.dispose();
    }
  }

  /**
   * Clears Browser Cache Storage (`ai-bouncer-cache-v1`) statically.
   */
  public static async clearCache(cacheName?: string): Promise<boolean> {
    const cache = new AssetCache(cacheName);
    return cache.clearCache();
  }

  /**
   * Disposes this WebGuard instance, unhooks interceptors/listeners, and releases ONNX session memory.
   */
  public async dispose(): Promise<void> {
    if (this.restoreFetchFn) {
      this.restoreFetchFn();
      this.restoreFetchFn = null;
    }
    for (const cleanup of this.cleanupCallbacks) {
      cleanup();
    }
    this.cleanupCallbacks.clear();

    await this.bouncer.dispose();

    if (WebGuard.instance === this) {
      WebGuard.instance = null;
    }
  }

  /**
   * Clears cached model & vector assets from Browser Cache Storage (`ai-bouncer-cache-v1`).
   */
  public async clearCache(): Promise<boolean> {
    return this.bouncer.clearCache();
  }

  /**
   * Lists cached asset URLs currently stored in Browser Cache Storage (`ai-bouncer-cache-v1`).
   */
  public async getCachedUrls(): Promise<string[]> {
    return this.bouncer.getCachedUrls();
  }

  /**
   * Check any text payload or HTTP request input.
   * For raw strings, evaluates against both query-parameter (GET /search) and
   * form-body (POST /api/comments) canonical contexts so SQLi and XSS payloads
   * align accurately with the precomputed model vectors.
   */
  public async check(input: string | RequestInput): Promise<ClassificationResult> {
    if (typeof input !== "string") {
      return this.bouncer.classify(input);
    }

    const queryResult = await this.bouncer.classify({
      method: "GET",
      path: "/search",
      params: { q: input }
    });
    const bodyResult = await this.bouncer.classify({
      method: "POST",
      path: "/api/comments",
      body: input
    });

    const totalLatencyMs = Number(
      ((queryResult.latencyMs ?? 0) + (bodyResult.latencyMs ?? 0)).toFixed(2)
    );

    const chosen = this.pickBestResult(queryResult, bodyResult);
    return {
      ...chosen,
      latencyMs: totalLatencyMs,
      provider: this.getExecutionProvider()
    };
  }

  private pickBestResult(
    queryResult: ClassificationResult,
    bodyResult: ClassificationResult
  ): ClassificationResult {
    if (queryResult.isAttack && bodyResult.isAttack) {
      return queryResult.nearestDistance <= bodyResult.nearestDistance
        ? queryResult
        : bodyResult;
    }
    if (queryResult.isAttack) return queryResult;
    if (bodyResult.isAttack) return bodyResult;

    return queryResult.nearestDistance <= bodyResult.nearestDistance
      ? queryResult
      : bodyResult;
  }

  /**
   * Automatically protect an HTML `<form>` from SQLi & XSS submissions.
   * Scans all text-bearing inputs, textareas, and selects before submit.
   */
  public protectForm(
    formSelector: string | HTMLFormElement,
    options: ProtectFormOptions = {}
  ): () => void {
    if (typeof window === "undefined" || typeof document === "undefined") {
      throw new Error("[WebGuard] protectForm() is only supported in browser environments.");
    }

    const form =
      typeof formSelector === "string"
        ? document.querySelector<HTMLFormElement>(formSelector)
        : formSelector;

    if (!form) {
      throw new Error(`[WebGuard] Form not found: ${formSelector}`);
    }

    const ignoredInputTypes = new Set(["file", "submit", "button", "reset", "image"]);

    const handleSubmit = async (event: SubmitEvent) => {
      event.preventDefault();
      event.stopPropagation();

      const elements = Array.from(form.elements) as (
        | HTMLInputElement
        | HTMLTextAreaElement
        | HTMLSelectElement
      )[];

      for (const el of elements) {
        if (!el.name || el.disabled || !el.value) continue;
        if ("type" in el && typeof el.type === "string" && ignoredInputTypes.has(el.type.toLowerCase())) {
          continue;
        }

        const val = el.value.trim();
        if (!val) continue;

        const result = await this.check(val);
        if (result.isAttack) {
          if (options.onBlocked) {
            options.onBlocked({
              form,
              field: el.name,
              value: val,
              result
            });
          } else {
            console.warn(`[WebGuard] Blocked malicious submission in field '${el.name}':`, result);
          }
          return;
        }
      }

      if (options.onPassed) {
        options.onPassed(form);
      } else {
        form.submit();
      }
    };

    form.addEventListener("submit", handleSubmit);

    const unsubscribe = () => {
      form.removeEventListener("submit", handleSubmit);
      this.cleanupCallbacks.delete(unsubscribe);
    };
    this.cleanupCallbacks.add(unsubscribe);

    return unsubscribe;
  }

  /**
   * Global Fetch Interceptor
   * Intercepts `window.fetch` to inspect Request objects, URLs, query params, headers,
   * and string/URLSearchParams bodies without consuming the original request stream.
   */
  public interceptFetch(options: InterceptFetchOptions = {}): () => void {
    if (typeof window === "undefined" || !window.fetch) {
      throw new Error("[WebGuard] interceptFetch() is only supported in browser environments.");
    }

    // Prevent double-wrapping if interceptFetch is called multiple times
    if (this.restoreFetchFn) {
      this.restoreFetchFn();
      this.restoreFetchFn = null;
    }

    const originalFetch = window.fetch.bind(window);

    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      const reqInput = await this.buildRequestInput(input, urlStr, init);
      const result = await this.bouncer.classify(reqInput);

      if (result.isAttack) {
        if (options.onBlocked) {
          options.onBlocked(urlStr, result);
        }
        throw new DOMException(
          `[WebGuard] Request blocked due to detected ${result.label.toUpperCase()} attack pattern.`,
          "AbortError"
        );
      }

      return originalFetch(input, init);
    };

    const restore = () => {
      window.fetch = originalFetch;
      if (this.restoreFetchFn === restore) {
        this.restoreFetchFn = null;
      }
    };

    this.restoreFetchFn = restore;
    return restore;
  }

  private async buildRequestInput(
    input: RequestInfo | URL,
    urlStr: string,
    init?: RequestInit
  ): Promise<RequestInput> {
    const isRequestObj = typeof Request !== "undefined" && input instanceof Request;

    let path = "/";
    const params: Record<string, string> = {};

    try {
      const base =
        typeof window !== "undefined" && window.location ? window.location.origin : "http://localhost";
      const parsed = new URL(urlStr, base);
      path = parsed.pathname;
      parsed.searchParams.forEach((value, key) => {
        params[key] = value;
      });
    } catch {
      path = urlStr;
    }

    const headers: Record<string, string> = {};
    if (isRequestObj) {
      input.headers.forEach((v, k) => {
        headers[k] = v;
      });
    }
    if (init?.headers) {
      if (typeof Headers !== "undefined" && init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) {
          headers[k] = v;
        }
      } else {
        Object.assign(headers, init.headers);
      }
    }

    const method = (init?.method || (isRequestObj ? input.method : "GET") || "GET").toUpperCase();

    let body: string | undefined;
    if (init?.body !== undefined && init?.body !== null) {
      if (typeof init.body === "string") {
        body = init.body;
      } else if (typeof URLSearchParams !== "undefined" && init.body instanceof URLSearchParams) {
        body = init.body.toString();
      }
    } else if (isRequestObj && method !== "GET" && method !== "HEAD" && !input.bodyUsed) {
      try {
        const clonedText = await input.clone().text();
        if (clonedText) {
          body = clonedText;
        }
      } catch {
        // Non-text or locked body stream; skip body extraction safely
      }
    }

    return {
      method,
      path,
      params: Object.keys(params).length > 0 ? params : undefined,
      body,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined
    };
  }

  /**
   * Inspect actual active execution provider ("webgpu" or "wasm")
   */
  public getExecutionProvider(): ActiveExecutionProvider {
    return this.bouncer.getActiveProvider();
  }
}
