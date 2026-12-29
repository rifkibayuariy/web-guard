import { WebGuard, DEFAULT_CACHE_NAME } from "/dist/index.mjs";

const logBox = document.getElementById("log-box");
const matrixTbody = document.getElementById("matrix-tbody");
const driftTbody = document.getElementById("drift-tbody");
const apiTbody = document.getElementById("api-tbody");
const suiteStatus = document.getElementById("suite-status");

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function log(msg) {
  const ts = new Date().toISOString().slice(11, 23);
  logBox.textContent += `[${ts}] ${msg}\n`;
  logBox.scrollTop = logBox.scrollHeight;
  console.log(msg);
}

function badge(type, text) {
  const cls = type === "ok" ? "b-ok" : type === "warn" ? "b-warn" : "b-err";
  return `<span class="badge ${cls}">${escapeHtml(text)}</span>`;
}

async function refreshCacheCounter() {
  if (typeof caches === "undefined") {
    document.getElementById("env-cached-count").textContent = "Cache API Unavailable";
    return [];
  }
  try {
    const has = await caches.has(DEFAULT_CACHE_NAME);
    if (!has) {
      document.getElementById("env-cached-count").textContent = "0 files (empty)";
      return [];
    }
    const c = await caches.open(DEFAULT_CACHE_NAME);
    const keys = await c.keys();
    document.getElementById("env-cached-count").textContent = `${keys.length} files cached`;
    return keys.map(k => k.url);
  } catch (e) {
    document.getElementById("env-cached-count").textContent = `Error: ${e.message}`;
    return [];
  }
}

async function detectEnvironment() {
  const cacheOk = typeof caches !== "undefined";
  document.getElementById("env-cache").textContent =
    `isSecureContext=${window.isSecureContext} | caches=${cacheOk ? "Available" : "Unavailable"}`;

  if (!("gpu" in navigator)) {
    document.getElementById("env-webgpu").textContent = "navigator.gpu NOT supported in this browser";
  } else {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) {
        document.getElementById("env-webgpu").textContent = "navigator.gpu present, but requestAdapter() returned null";
      } else {
        const info = adapter.info || {};
        const desc =
          [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" / ") ||
          "GPUAdapter Ready";
        document.getElementById("env-webgpu").textContent = `Available (${desc})`;
      }
    } catch (err) {
      document.getElementById("env-webgpu").textContent = `Adapter error: ${err.message}`;
    }
  }
  await refreshCacheCounter();
}

const SAMPLES = [
  { id: "sqli_classic", name: "SQLi Classic", input: "admin' OR '1'='1", expectAttack: true },
  { id: "sqli_num", name: "SQLi Numeric", input: "' OR 1=1--", expectAttack: true },
  { id: "xss_script", name: "XSS Script", input: "<script>alert('pwned')</script>", expectAttack: true },
  { id: "xss_img", name: "XSS IMG onerror", input: "<img src=x onerror=alert(document.cookie)>", expectAttack: true },
  { id: "clean_apos", name: "Clean + Apostrof", input: "Jum'at sore beli baju hitam ukuran L", expectAttack: false },
  { id: "malformed_pct", name: "Malformed % + Encoded XSS", input: "50% off %3Cscript%3Ealert(1)%3C%2Fscript%3E", expectAttack: true }
];

async function runMatrixSuite() {
  matrixTbody.innerHTML = "";
  driftTbody.innerHTML = "";

  // Clear CacheStorage before matrix run so updated local .onnx files are always fetched fresh
  await WebGuard.clearCache();
  await refreshCacheCounter();

  const configs = [
    { key: "fp32_wasm", title: "FP32 + WASM", quantized: false, provider: "wasm" },
    { key: "int8_wasm", title: "INT8 + WASM", quantized: true, provider: "wasm" },
    { key: "fp32_webgpu", title: "FP32 + WebGPU", quantized: false, provider: "webgpu" },
    { key: "int8_webgpu", title: "INT8 + WebGPU", quantized: true, provider: "webgpu" }
  ];

  const resultsByCombo = {};

  for (const cfg of configs) {
    log(`--- Testing Matrix: ${cfg.title} (quantized=${cfg.quantized}, executionProvider="${cfg.provider}") ---`);
    await WebGuard.reset();

    const tr = document.createElement("tr");
    matrixTbody.appendChild(tr);
    tr.innerHTML = `<td><strong>${escapeHtml(cfg.title)}</strong></td><td><code>${escapeHtml(cfg.provider)}</code></td><td colspan="4">Running...</td>`;

    const t0 = performance.now();
    try {
      const guard = await WebGuard.init({
        modelBaseUrl: "/models",
        wasmPaths: "/wasm/",
        quantized: cfg.quantized,
        executionProvider: cfg.provider,
        sensitivity: "low",
        enableCache: true
      });
      const initMs = (performance.now() - t0).toFixed(2);
      const active = guard.getExecutionProvider();
      const providerMatch = active === cfg.provider;

      let passCount = 0;
      resultsByCombo[cfg.key] = {};

      for (const sample of SAMPLES) {
        const res = await guard.check(sample.input);
        resultsByCombo[cfg.key][sample.id] = res;
        const ok = res.isAttack === sample.expectAttack && res.provider === cfg.provider;
        if (ok) passCount++;
        log(
          `  [${cfg.title}] ${sample.name}: label=${res.label}, isAttack=${res.isAttack}, dist=${res.nearestDistance}, latency=${res.latencyMs}ms, provider=${res.provider}`
        );
      }

      const allOk = providerMatch && passCount === SAMPLES.length;
      tr.innerHTML = `
        <td><strong>${escapeHtml(cfg.title)}</strong></td>
        <td><code>${escapeHtml(cfg.provider)}</code></td>
        <td><code>${escapeHtml(active)}</code> ${providerMatch ? badge("ok", "VERIFIED") : badge("err", "SILENT FALLBACK!")}</td>
        <td>${initMs} ms</td>
        <td>${passCount}/${SAMPLES.length} passed</td>
        <td>${allOk ? badge("ok", "PASS") : badge("err", "FAIL")}</td>
      `;
    } catch (err) {
      const initMs = (performance.now() - t0).toFixed(2);
      const msg = err instanceof Error ? err.message : String(err);
      log(`  [${cfg.title}] ERROR after ${initMs}ms: ${msg}`);
      const isNoGpuEnv = msg.includes("navigator.gpu");
      const linuxHint =
        isNoGpuEnv && navigator.userAgent.includes("Linux")
          ? "<br/><small style='color:#fbbf24'>Tip Linux Chrome/Edge: aktifkan <code>chrome://flags/#enable-unsafe-webgpu</code> &amp; <code>chrome://flags/#enable-vulkan</code> (atau jalankan browser dengan flag <code>--enable-unsafe-webgpu --enable-features=Vulkan</code>).</small>"
          : "";
      tr.innerHTML = `
        <td><strong>${escapeHtml(cfg.title)}</strong></td>
        <td><code>${escapeHtml(cfg.provider)}</code></td>
        <td><code>none</code></td>
        <td>${initMs} ms</td>
        <td>-</td>
        <td>${isNoGpuEnv ? badge("warn", "NO WEBGPU ADAPTER") : badge("err", "OPERATOR / SESSION ERROR")}<br/><small>${escapeHtml(msg)}</small>${linuxHint}</td>
      `;
    }
  }

  // Render FP32 vs INT8 comparison rows
  for (const sample of SAMPLES) {
    const fw = resultsByCombo.fp32_wasm?.[sample.id];
    const iw = resultsByCombo.int8_wasm?.[sample.id];
    const fg = resultsByCombo.fp32_webgpu?.[sample.id];
    const ig = resultsByCombo.int8_webgpu?.[sample.id];

    const fmt = (r, base) => {
      if (!r) return `<span style="color:var(--muted)">N/A</span>`;
      const drift = base ? ` (Δ=${Math.abs(r.nearestDistance - base.nearestDistance).toFixed(4)})` : "";
      return `<code>${escapeHtml(r.label)}</code> · ${r.nearestDistance}${drift}<br/><small style="color:var(--muted)">${r.latencyMs} ms</small>`;
    };

    const row = document.createElement("tr");
    row.innerHTML = `
      <td><strong>${escapeHtml(sample.name)}</strong><br/><small style="color:var(--muted)">${escapeHtml(sample.input)}</small></td>
      <td>${fmt(fw)}</td>
      <td>${fmt(iw, fw)}</td>
      <td>${fmt(fg)}</td>
      <td>${fmt(ig, fg)}</td>
    `;
    driftTbody.appendChild(row);
  }

  await refreshCacheCounter();
  return resultsByCombo;
}

function appendApiRow(sub, scenario, ok, detail) {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><strong>${escapeHtml(sub)}</strong></td>
    <td>${escapeHtml(scenario)}</td>
    <td>${ok ? badge("ok", "PASS") : badge("err", "FAIL")}</td>
    <td>${escapeHtml(detail)}</td>
  `;
  apiTbody.appendChild(tr);
  log(`[API TEST] ${sub} - ${scenario}: ${ok ? "PASS" : "FAIL"} (${detail})`);
  return ok;
}

async function runBrowserApiSuite() {
  apiTbody.innerHTML = "";
  let allPass = true;

  // 1. Web Cache API Cold Miss -> Warm Hit verification
  await WebGuard.reset();
  await WebGuard.clearCache();
  await fetch("/api/network-stats", { method: "DELETE" });
  await refreshCacheCounter();

  const tCold0 = performance.now();
  const guardCold = await WebGuard.init({
    modelBaseUrl: "/models",
    wasmPaths: "/wasm/",
    quantized: true,
    executionProvider: "auto",
    sensitivity: "low",
    enableCache: true
  });
  const coldMs = (performance.now() - tCold0).toFixed(2);
  const statsAfterCold = await (await fetch("/api/network-stats")).json();
  const cachedUrls = await guardCold.getCachedUrls();

  if (typeof caches !== "undefined") {
    allPass =
      appendApiRow(
        "Web Cache API",
        "Cold Load (Cache Miss -> Populate)",
        statsAfterCold.totalModelRequests === 5 && cachedUrls.length === 5,
        `Network fetches=${statsAfterCold.totalModelRequests}, Cache entries=${cachedUrls.length}, Init=${coldMs} ms`
      ) && allPass;

    await WebGuard.reset();
    const tWarm0 = performance.now();
    const guardWarm = await WebGuard.init({
      modelBaseUrl: "/models",
      wasmPaths: "/wasm/",
      quantized: true,
      executionProvider: "auto",
      sensitivity: "low",
      enableCache: true
    });
    const warmMs = (performance.now() - tWarm0).toFixed(2);
    const statsAfterWarm = await (await fetch("/api/network-stats")).json();

    allPass =
      appendApiRow(
        "Web Cache API",
        "Warm Load (100% Cache Hit, 0 Network Fetch)",
        statsAfterWarm.totalModelRequests === 5 && Boolean(guardWarm),
        `Network fetches delta=+${statsAfterWarm.totalModelRequests - 5}, Warm Init=${warmMs} ms (vs Cold ${coldMs} ms)`
      ) && allPass;
  } else {
    appendApiRow("Web Cache API", "Fallback Mode", true, "caches undefined; direct fetch fallback active");
  }

  // 2. interceptFetch() verification
  const guard = WebGuard.getInstance();
  let blockedCallbacks = 0;
  const restoreFetch = guard.interceptFetch({
    onBlocked: (url, res) => {
      blockedCallbacks++;
      log(`  [interceptFetch onBlocked] url=${url} label=${res.label} dist=${res.nearestDistance}`);
    }
  });

  try {
    // 2a. Clean GET request
    const cleanGetRes = await fetch("/api/echo?q=sepatu+running+original");
    const cleanGetJson = await cleanGetRes.json();
    allPass =
      appendApiRow(
        "interceptFetch()",
        "Clean GET Request",
        cleanGetRes.ok && cleanGetJson.query?.q === "sepatu running original",
        `HTTP ${cleanGetRes.status}, echoed query="${cleanGetJson.query?.q}"`
      ) && allPass;

    // 2b. Clean POST Request Object (verifies Request.clone() preserves body stream!)
    const cleanReqObj = new Request("/api/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Widget", price: 29.99, category: "electronics" })
    });
    const cleanPostRes = await fetch(cleanReqObj);
    const cleanPostJson = await cleanPostRes.json();
    allPass =
      appendApiRow(
        "interceptFetch()",
        "Clean Request Object POST (Stream Integrity)",
        cleanPostRes.ok && cleanPostJson.body.includes('"Widget"'),
        `Server received intact body: ${cleanPostJson.body}`
      ) && allPass;

    // 2c. Malicious URLSearchParams POST
    const statsBeforeAttack = await (await fetch("/api/network-stats")).json();
    let blockedFormEncoded = false;
    try {
      await fetch("/api/login", {
        method: "POST",
        body: new URLSearchParams({ username: "admin' OR '1'='1", password: "123" })
      });
    } catch (err) {
      blockedFormEncoded = err.name === "AbortError";
    }

    // 2d. Malicious Request Object POST (JSON XSS)
    let blockedReqObj = false;
    try {
      const xssReq = new Request("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comment: "<script>alert('xss')</script>" })
      });
      await fetch(xssReq);
    } catch (err) {
      blockedReqObj = err.name === "AbortError";
    }

    restoreFetch();
    const statsAfterAttack = await (await fetch("/api/network-stats")).json();
    const zeroServerLeak = statsAfterAttack.apiLoginHits === statsBeforeAttack.apiLoginHits;

    allPass =
      appendApiRow(
        "interceptFetch()",
        "Block SQLi (URLSearchParams) & XSS (Request Object)",
        blockedFormEncoded && blockedReqObj && blockedCallbacks === 2 && zeroServerLeak,
        `blockedForm=${blockedFormEncoded}, blockedRequestObj=${blockedReqObj}, onBlocked=${blockedCallbacks}, serverLoginHitsDelta=${statsAfterAttack.apiLoginHits - statsBeforeAttack.apiLoginHits}`
      ) && allPass;
  } finally {
    restoreFetch();
  }

  // 2e. Concurrent check() stress test (verifies ORT execution queue prevents "Session already started")
  const concurrentGuard = WebGuard.getInstance();
  const [c1, c2, c3] = await Promise.all([
    concurrentGuard.check("admin' OR '1'='1"),
    concurrentGuard.check("<script>alert(1)</script>"),
    concurrentGuard.check("sepatu running pria original")
  ]);
  allPass =
    appendApiRow(
      "Concurrency Queue",
      "Parallel Promise.all([check(), check(), check()])",
      c1.isAttack === true && c2.isAttack === true && c3.isAttack === false,
      `c1=${c1.label}, c2=${c2.label}, c3=${c3.label} (0 'Session already started' errors)`
    ) && allPass;

  // 3. protectForm() programmatic submit verification
  if (interactiveUnprotect) {
    interactiveUnprotect();
    interactiveUnprotect = null;
  }
  const demoForm = document.getElementById("demo-form");
  const userEl = document.getElementById("f-username");
  const commentEl = document.getElementById("f-comment");

  let resolveFormEvent = null;
  const unprotectTest = guard.protectForm(demoForm, {
    onBlocked: ev => {
      if (resolveFormEvent) resolveFormEvent({ blocked: true, field: ev.field, label: ev.result.label });
    },
    onPassed: () => {
      if (resolveFormEvent) resolveFormEvent({ blocked: false });
    }
  });

  const triggerSubmitAndWait = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("protectForm timeout")), 5000);
      resolveFormEvent = res => {
        clearTimeout(timer);
        resolveFormEvent = null;
        resolve(res);
      };
      demoForm.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    });

  userEl.value = "admin' OR '1'='1";
  commentEl.value = "Halo";
  const sqliFormRes = await triggerSubmitAndWait();
  const sqliFormBlocked = sqliFormRes?.blocked === true && sqliFormRes?.field === "username";

  userEl.value = "Rifki";
  commentEl.value = "Jum'at sore beli baju ukuran L";
  const cleanFormRes = await triggerSubmitAndWait();
  const cleanFormPassed = cleanFormRes?.blocked === false;

  unprotectTest();
  await bindInteractiveDemoForm();

  allPass =
    appendApiRow(
      "protectForm()",
      "Block SQLi Input & Allow Clean Input + Apostrophe",
      sqliFormBlocked && cleanFormPassed,
      `sqliBlocked=${sqliFormBlocked}, cleanAllowed=${cleanFormPassed}`
    ) && allPass;

  await refreshCacheCounter();
  return allPass;
}

let interactiveUnprotect = null;
async function bindInteractiveDemoForm() {
  if (interactiveUnprotect) {
    interactiveUnprotect();
    interactiveUnprotect = null;
  }
  let guard;
  try {
    guard = WebGuard.getInstance();
  } catch {
    guard = await WebGuard.init({
      modelBaseUrl: "/models",
      wasmPaths: "/wasm/",
      quantized: true,
      executionProvider: "auto",
      sensitivity: "low"
    });
  }
  const feedback = document.getElementById("form-feedback");
  interactiveUnprotect = guard.protectForm("#demo-form", {
    onBlocked: ({ field, result }) => {
      feedback.style.color = "#f87171";
      feedback.textContent = `🚨 BLOCKED on "${field}": ${result.label.toUpperCase()} (dist=${result.nearestDistance}, ${result.latencyMs}ms, ${result.provider})`;
    },
    onPassed: () => {
      feedback.style.color = "#4ade80";
      feedback.textContent = `🟢 ALLOWED: Semua field aman! (provider=${guard.getExecutionProvider()})`;
    }
  });
}

document.getElementById("preset-sqli").addEventListener("click", () => {
  document.getElementById("f-username").value = "admin' OR '1'='1";
  document.getElementById("f-comment").value = "percobaan login";
});

document.getElementById("preset-xss").addEventListener("click", () => {
  document.getElementById("f-username").value = "budi";
  document.getElementById("f-comment").value = "<img src=x onerror=alert(document.cookie)>";
});

document.getElementById("preset-clean").addEventListener("click", () => {
  document.getElementById("f-username").value = "O'Connor";
  document.getElementById("f-comment").value = "Jum'at sore beli kemeja hitam ukuran L 🚀";
});

document.getElementById("btn-run-all").addEventListener("click", async e => {
  e.target.disabled = true;
  suiteStatus.textContent = "Running Full Suite...";
  try {
    await runMatrixSuite();
    const apiOk = await runBrowserApiSuite();
    await bindInteractiveDemoForm();
    suiteStatus.textContent = apiOk ? "Completed (Check Matrix & API Tables)" : "Completed with Issues";
  } finally {
    e.target.disabled = false;
  }
});

document.getElementById("btn-run-matrix").addEventListener("click", async e => {
  e.target.disabled = true;
  suiteStatus.textContent = "Running 4-Matrix...";
  try {
    await runMatrixSuite();
    await bindInteractiveDemoForm();
    suiteStatus.textContent = "Matrix Done";
  } finally {
    e.target.disabled = false;
  }
});

document.getElementById("btn-run-apis").addEventListener("click", async e => {
  e.target.disabled = true;
  suiteStatus.textContent = "Running Browser API Tests...";
  try {
    const ok = await runBrowserApiSuite();
    suiteStatus.textContent = ok ? "Browser APIs PASS" : "Browser APIs FAIL";
  } finally {
    e.target.disabled = false;
  }
});

document.getElementById("btn-clear-cache").addEventListener("click", async () => {
  await WebGuard.clearCache();
  await refreshCacheCounter();
  log("CacheStorage cleared.");
});

await detectEnvironment();
await bindInteractiveDemoForm();
log("Harness ready. Click 'Run Full 4-Matrix + Browser API Suite' to execute all browser tests.");
