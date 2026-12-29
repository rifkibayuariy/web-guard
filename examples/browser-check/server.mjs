import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "../..");

const PORT = Number(process.env.PORT || 4173);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".css": "text/css; charset=utf-8"
};

let stats = {
  modelFetches: {},
  totalModelRequests: 0,
  apiEchoHits: 0,
  apiLoginHits: 0
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function serveStaticFile(res, baseDir, relativePath, onServe) {
  const safeRel = relativePath.replace(/^\/+/, "");
  const resolved = path.resolve(baseDir, safeRel);
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    sendJson(res, 404, { error: `Not found: ${relativePath}` });
    return;
  }

  if (onServe) onServe(path.basename(resolved));

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";

  res.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": "no-store"
  });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || "/", `http://localhost:${PORT}`);
  const pathname = parsedUrl.pathname;

  if (pathname === "/" || pathname === "/index.html") {
    serveStaticFile(res, __dirname, "index.html");
    return;
  }

  if (pathname === "/app.mjs") {
    serveStaticFile(res, __dirname, "app.mjs");
    return;
  }

  if (pathname.startsWith("/dist/")) {
    serveStaticFile(res, path.join(projectRoot, "dist"), pathname.slice("/dist/".length));
    return;
  }

  if (pathname.startsWith("/models/")) {
    serveStaticFile(res, path.join(projectRoot, "models"), pathname.slice("/models/".length), filename => {
      stats.modelFetches[filename] = (stats.modelFetches[filename] || 0) + 1;
      stats.totalModelRequests += 1;
      console.log(`[MODEL FETCH] ${filename} (count=${stats.modelFetches[filename]})`);
    });
    return;
  }

  if (pathname.startsWith("/wasm/")) {
    serveStaticFile(
      res,
      path.join(projectRoot, "node_modules/onnxruntime-web/dist"),
      pathname.slice("/wasm/".length)
    );
    return;
  }

  if (pathname === "/api/network-stats") {
    if (req.method === "DELETE") {
      stats = { modelFetches: {}, totalModelRequests: 0, apiEchoHits: 0, apiLoginHits: 0 };
      sendJson(res, 200, { reset: true, stats });
      return;
    }
    sendJson(res, 200, stats);
    return;
  }

  if (pathname === "/api/echo") {
    stats.apiEchoHits += 1;
    const body = await readRequestBody(req);
    sendJson(res, 200, {
      ok: true,
      endpoint: "/api/echo",
      method: req.method,
      query: Object.fromEntries(parsedUrl.searchParams.entries()),
      body,
      apiEchoHits: stats.apiEchoHits
    });
    return;
  }

  if (pathname === "/api/login") {
    stats.apiLoginHits += 1;
    const body = await readRequestBody(req);
    sendJson(res, 200, {
      ok: true,
      endpoint: "/api/login",
      method: req.method,
      body,
      apiLoginHits: stats.apiLoginHits
    });
    return;
  }

  sendJson(res, 404, { error: `Route not found: ${pathname}` });
});

server.listen(PORT, () => {
  console.log("==============================================================");
  console.log(`🛡️  WebGuard Browser Check Server running!`);
  console.log(`👉 Open in Chrome / Edge: http://localhost:${PORT}`);
  console.log("==============================================================");
});
