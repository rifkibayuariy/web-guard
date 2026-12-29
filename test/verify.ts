import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { WebGuard, DEFAULT_MODEL_CDN } from "../src/index";

// Mock fetch for local testing without internet
const modelsDir = path.resolve(__dirname, "../models");
const originalFetch = globalThis.fetch;

globalThis.fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const urlStr = url.toString();
  if (
    urlStr.startsWith("http://local-models/") ||
    urlStr.startsWith(`${DEFAULT_MODEL_CDN}/`)
  ) {
    const filename = path.basename(urlStr);
    const filePath = path.join(modelsDir, filename);
    if (fs.existsSync(filePath)) {
      const buffer = fs.readFileSync(filePath);
      return new Response(buffer, {
        status: 200,
        headers: { "Content-Type": filename.endsWith(".json") ? "application/json" : "application/octet-stream" }
      });
    }
  }
  return originalFetch(url, init);
};

async function testSimplifiedAPI() {
  console.log("==================================================");
  console.log("🛡️  TESTING WEBGUARD HIGH-LEVEL PLUG & PROTECT API");
  console.log("==================================================");

  // 0. Verify canonical Hugging Face repository URL (`rifkibayuariyan/web-guard-models`)
  assert.equal(
    DEFAULT_MODEL_CDN,
    "https://huggingface.co/rifkibayuariyan/web-guard-models/resolve/main",
    "DEFAULT_MODEL_CDN must point to rifkibayuariyan/web-guard-models"
  );

  // 1. Verify forced "webgpu" throws in environments without WebGPU (no silent fallback)
  let forcedWebGpuThrew = false;
  try {
    await WebGuard.init({
      modelBaseUrl: "http://local-models/",
      executionProvider: "webgpu"
    });
  } catch (err) {
    forcedWebGpuThrew = err instanceof Error && err.message.includes("WebGPU");
  }
  assert.equal(forcedWebGpuThrew, true, "Forced executionProvider='webgpu' must throw when WebGPU is unavailable");
  console.log("✅ Forced WebGPU check passed (no silent fallback when WebGPU unavailable).");

  // 2. Verify default "auto" mode cleanly falls back to WASM and default CDN URL resolves
  console.log("⏳ Initializing WebGuard (default 'auto' provider & default CDN URL)...");
  const initStart = performance.now();
  const guard = await WebGuard.init({
    executionProvider: "auto",
    sensitivity: "low"
  });
  const initEnd = performance.now();
  console.log(`✅ WebGuard ready in ${(initEnd - initStart).toFixed(2)} ms!`);
  console.log(`Provider: ${guard.getExecutionProvider()}\n`);
  assert.equal(guard.getExecutionProvider(), "wasm");

  const samples = [
    { type: "SQL Injection (Classic)", payload: "admin' OR '1'='1", expectAttack: true },
    { type: "SQL Injection (Numeric)", payload: "' OR 1=1--", expectAttack: true },
    { type: "SQL Injection (UNION)", payload: "1 UNION SELECT username, password FROM users--", expectAttack: true },
    { type: "XSS Attack (Script Tag)", payload: "<script>alert('pwned')</script>", expectAttack: true },
    { type: "XSS Attack (Event Handler)", payload: "<img src=x onerror=alert(document.cookie)>", expectAttack: true },
    { type: "XSS Attack (SVG)", payload: "<svg onload=alert(1)>", expectAttack: true },
    { type: "Malformed % + Encoded XSS", payload: "50% off %3Cscript%3Ealert(1)%3C%2Fscript%3E", expectAttack: true },
    { type: "Clean Input", payload: "Baju kemeja warna hitam ukuran L", expectAttack: false },
    { type: "Clean + Apostrophe", payload: "Jum'at sore beli baju ukuran L", expectAttack: false },
    { type: "Clean + Malformed %", payload: "Diskon 50% hari ini %E0%A4%A", expectAttack: false },
    { type: "Clean + Emoji/Unicode", payload: "Halo semua 🚀 produk bagus banget ✨", expectAttack: false },
    { type: "Clean Empty String", payload: "", expectAttack: false },
    { type: "Clean Search", payload: "sepatu running pria original", expectAttack: false },
    { type: "Clean Email/Name", payload: "John Doe, developer@example.com", expectAttack: false }
  ];

  for (const s of samples) {
    const res = await guard.check(s.payload);
    const guardAction = res.isAttack ? "🚨 BLOCKED" : "🟢 ALLOWED";
    const testStatus = res.isAttack === s.expectAttack ? "✅ TEST PASS" : "❌ TEST FAIL";
    console.log(`[${guardAction}] [${testStatus}] (${s.type})`);
    console.log(`   Input      : "${s.payload}"`);
    console.log(`   Is Attack  : ${res.isAttack} (expected: ${s.expectAttack})`);
    console.log(`   Label      : ${res.label.toUpperCase()}`);
    console.log(`   Confidence : ${(res.confidence * 100).toFixed(1)}%`);
    console.log(`   Distance   : ${res.nearestDistance}`);
    console.log(`   Provider   : ${res.provider}`);
    console.log(`   Latency    : ${res.latencyMs} ms`);
    console.log("--------------------------------------------------");

    assert.equal(
      res.isAttack,
      s.expectAttack,
      `Expected isAttack=${s.expectAttack} for "${s.payload}", got ${res.isAttack} (label=${res.label}, dist=${res.nearestDistance})`
    );
    assert.equal(res.provider, "wasm");
  }

  // 3. Verify structured RequestInput mode (like interceptFetch / API calls)
  const reqLogin = await guard.check({
    method: "POST",
    path: "/api/login",
    body: "username=admin' OR '1'='1&password=123"
  });
  console.log(`[🚨 BLOCKED] [✅ TEST PASS] (Structured HTTP Login SQLi) -> ${reqLogin.label.toUpperCase()} (dist: ${reqLogin.nearestDistance})`);
  assert.equal(reqLogin.isAttack, true);

  const reqJson = await guard.check({
    method: "POST",
    path: "/api/products",
    body: JSON.stringify({ name: "Widget", price: 29.99, category: "electronics" }),
    headers: { "Content-Type": "application/json" }
  });
  console.log(`[🟢 ALLOWED] [✅ TEST PASS] (Structured HTTP JSON Clean) -> ${reqJson.label.toUpperCase()} (dist: ${reqJson.nearestDistance})`);
  assert.equal(reqJson.isAttack, false);

  // 3b. Verify concurrent Promise.all([guard.check(...)]) safety
  const [p1, p2, p3] = await Promise.all([
    guard.check("admin' OR '1'='1"),
    guard.check("<script>alert(1)</script>"),
    guard.check("sepatu running pria original")
  ]);
  assert.equal(p1.isAttack, true);
  assert.equal(p2.isAttack, true);
  assert.equal(p3.isAttack, false);
  console.log("✅ Concurrent Promise.all([guard.check(...)]) queue serialization verified.");

  // 4. Verify AssetCache hit/miss & HTTP 404 error propagation (without blind double-fetch)
  let fetch404Count = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (url.toString().includes("missing-file.json")) {
      fetch404Count++;
      return new Response("<html>Not Found</html>", { status: 404, statusText: "Not Found" });
    }
    return prevFetch(url, init);
  };
  const { AssetCache } = await import("../src/index");
  const testCache = new AssetCache();
  await assert.rejects(
    () => testCache.fetchWithCache("http://local-models/missing-file.json", "json"),
    /404/
  );
  assert.equal(fetch404Count, 1, "HTTP 404 must fail immediately without duplicate retry");
  globalThis.fetch = prevFetch;
  console.log("✅ AssetCache HTTP 404 handling verified.");

  // 5. Verify interceptFetch() with Request object (stream preservation) & URLSearchParams
  let echoedBody = "";
  const mockWindow: any = {
    location: { origin: "http://localhost:4173" },
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (input instanceof Request) {
        echoedBody = await input.text();
      } else if (typeof init?.body === "string") {
        echoedBody = init.body;
      }
      return new Response(JSON.stringify({ ok: true, echoedBody }), { status: 200 });
    }
  };
  (globalThis as any).window = mockWindow;

  let blockedCount = 0;
  const restore = guard.interceptFetch({
    onBlocked: () => {
      blockedCount++;
    }
  });

  // 5a. Clean Request object POST -> stream must remain intact for downstream fetch
  const cleanReq = new Request("http://localhost:4173/api/products", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Widget", price: 29.99, category: "electronics" })
  });
  const cleanResp = await mockWindow.fetch(cleanReq);
  assert.equal(cleanResp.status, 200);
  assert.ok(echoedBody.includes('"Widget"'), "Original Request stream must remain unconsumed");

  // 5b. Malicious Request object POST -> must be blocked before reaching original fetch
  const attackReq = new Request("http://localhost:4173/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "username=admin' OR '1'='1&password=123"
  });
  await assert.rejects(() => mockWindow.fetch(attackReq), /Request blocked/);

  // 5c. Malicious URLSearchParams POST -> must be blocked
  await assert.rejects(
    () =>
      mockWindow.fetch("http://localhost:4173/api/login", {
        method: "POST",
        body: new URLSearchParams({ username: "admin' OR '1'='1", password: "123" })
      }),
    /Request blocked/
  );
  assert.equal(blockedCount, 2, "onBlocked callback must fire for each blocked fetch");
  restore();
  delete (globalThis as any).window;
  console.log("✅ interceptFetch() Request object & URLSearchParams verification passed.");

  // 6. Verify async session disposal & reset()
  await WebGuard.reset();
  assert.throws(() => WebGuard.getInstance(), /Instance not created yet/);
  console.log("✅ WebGuard.reset() & ONNX session disposal verified.");

  console.log("\n🎉 All verification assertions passed!");
}

testSimplifiedAPI().catch(err => {
  console.error("❌ Test failed:", err);
  process.exit(1);
});
