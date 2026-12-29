import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { WebGuard, DEFAULT_MODEL_CDN } from "../src/index";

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

async function testQuantizedModel() {
  console.log("==================================================");
  console.log("⚡ TESTING WEBGUARD QUANTIZED MODEL (INT8)");
  console.log("==================================================");

  const fp32Path = path.join(modelsDir, "embedding_model.onnx");
  const int8Path = path.join(modelsDir, "embedding_model_quant.onnx");

  assert.equal(
    fs.existsSync(int8Path),
    true,
    "models/embedding_model_quant.onnx not found. Run `npm run quantize` first."
  );

  const fp32SizeMb = fs.statSync(fp32Path).size / (1024 * 1024);
  const int8SizeMb = fs.statSync(int8Path).size / (1024 * 1024);
  const reductionPct = (1 - int8SizeMb / fp32SizeMb) * 100;
  console.log(
    `📦 Model Size: FP32 = ${fp32SizeMb.toFixed(2)} MB -> INT8 = ${int8SizeMb.toFixed(2)} MB (-${reductionPct.toFixed(1)}%)\n`
  );

  const samples = [
    { type: "SQL Injection (Classic)", payload: "admin' OR '1'='1", expectAttack: true },
    { type: "SQL Injection (Numeric)", payload: "' OR 1=1--", expectAttack: true },
    { type: "SQL Injection (UNION)", payload: "1 UNION SELECT username, password FROM users--", expectAttack: true },
    { type: "XSS Attack (Script Tag)", payload: "<script>alert('pwned')</script>", expectAttack: true },
    { type: "XSS Attack (Event Handler)", payload: "<img src=x onerror=alert(document.cookie)>", expectAttack: true },
    { type: "XSS Attack (SVG)", payload: "<svg onload=alert(1)>", expectAttack: true },
    { type: "Clean Input", payload: "Baju kemeja warna hitam ukuran L", expectAttack: false },
    { type: "Clean + Apostrophe", payload: "Jum'at sore beli baju ukuran L", expectAttack: false },
    { type: "Clean Search", payload: "sepatu running pria original", expectAttack: false },
    { type: "Clean Email/Name", payload: "John Doe, developer@example.com", expectAttack: false }
  ];

  // 1. Run FP32 baseline
  await WebGuard.reset();
  const fp32Start = performance.now();
  const fp32Guard = await WebGuard.init({
    modelBaseUrl: "http://local-models/",
    quantized: false,
    executionProvider: "wasm",
    sensitivity: "low"
  });
  const fp32InitMs = performance.now() - fp32Start;

  const fp32Results = [];
  for (const s of samples) {
    fp32Results.push(await fp32Guard.check(s.payload));
  }

  // 2. Run INT8 quantized model (also verifies automatic singleton reconfiguration)
  const int8Start = performance.now();
  const int8Guard = await WebGuard.init({
    modelBaseUrl: "http://local-models",
    quantized: true,
    executionProvider: "wasm",
    sensitivity: "low"
  });
  const int8InitMs = performance.now() - int8Start;

  console.log(`⏱️  Init Time: FP32 = ${fp32InitMs.toFixed(2)} ms | INT8 = ${int8InitMs.toFixed(2)} ms\n`);

  let maxDrift = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const rFp32 = fp32Results[i];
    const rInt8 = await int8Guard.check(s.payload);
    const drift = Math.abs(rFp32.nearestDistance - rInt8.nearestDistance);
    if (drift > maxDrift) maxDrift = drift;

    const guardAction = rInt8.isAttack ? "🚨 BLOCKED" : "🟢 ALLOWED";
    const testStatus = rInt8.isAttack === s.expectAttack ? "✅ TEST PASS" : "❌ TEST FAIL";

    console.log(`[${guardAction}] [${testStatus}] (${s.type})`);
    console.log(`   Input      : "${s.payload}"`);
    console.log(`   FP32       : ${rFp32.label.toUpperCase()} (dist: ${rFp32.nearestDistance}, ${rFp32.latencyMs} ms)`);
    console.log(`   INT8       : ${rInt8.label.toUpperCase()} (dist: ${rInt8.nearestDistance}, ${rInt8.latencyMs} ms)`);
    console.log(`   Dist Drift : ${drift.toFixed(4)}`);
    console.log("--------------------------------------------------");

    assert.equal(
      rInt8.isAttack,
      s.expectAttack,
      `INT8 expected isAttack=${s.expectAttack} for "${s.payload}", got ${rInt8.isAttack} (label=${rInt8.label}, dist=${rInt8.nearestDistance})`
    );
    assert.equal(
      rInt8.label,
      rFp32.label,
      `INT8 label mismatch vs FP32 for "${s.payload}": INT8=${rInt8.label}, FP32=${rFp32.label}`
    );
    assert.ok(
      drift < 0.01,
      `Distance drift too large for "${s.payload}": ${drift}`
    );
    assert.equal(rInt8.provider, "wasm");
  }

  // 3. Verify structured HTTP requests with INT8
  const reqLogin = await int8Guard.check({
    method: "POST",
    path: "/api/login",
    body: "username=admin' OR '1'='1&password=123"
  });
  console.log(
    `[🚨 BLOCKED] [✅ TEST PASS] (INT8 Structured HTTP Login SQLi) -> ${reqLogin.label.toUpperCase()} (dist: ${reqLogin.nearestDistance})`
  );
  assert.equal(reqLogin.isAttack, true);
  assert.equal(reqLogin.label, "sqli");

  const reqJson = await int8Guard.check({
    method: "POST",
    path: "/api/products",
    body: JSON.stringify({ name: "Widget", price: 29.99, category: "electronics" }),
    headers: { "Content-Type": "application/json" }
  });
  console.log(
    `[🟢 ALLOWED] [✅ TEST PASS] (INT8 Structured HTTP JSON Clean) -> ${reqJson.label.toUpperCase()} (dist: ${reqJson.nearestDistance})`
  );
  assert.equal(reqJson.isAttack, false);
  assert.equal(reqJson.label, "clean");

  await WebGuard.reset();
  console.log(`\n🎉 All INT8 quantized assertions passed! (Max distance drift vs FP32: ${maxDrift.toFixed(4)})`);
}

testQuantizedModel().catch(err => {
  console.error("❌ Quantized test failed:", err);
  process.exit(1);
});
