/**
 * Feature Extractor & Request Canonicalization
 * Mirrors the feature extraction logic of ai_bouncer (Shannon Entropy, Densities, Regex Indicator Flags)
 */

export interface RequestInput {
  method?: string;
  path?: string;
  body?: string;
  userAgent?: string;
  params?: Record<string, any>;
  headers?: Record<string, string>;
}

export function calculateEntropy(str: string): number {
  if (!str) return 0.0;
  const freq: Record<string, number> = {};
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    freq[c] = (freq[c] || 0) + 1;
  }
  const len = str.length;
  let entropy = 0.0;
  for (const count of Object.values(freq)) {
    const p = count / len;
    if (p > 0) {
      entropy -= p * Math.log2(p);
    }
  }
  return entropy;
}

export function entropyBucket(entropy: number): string {
  if (entropy <= 2.5) return "low";
  if (entropy <= 4.0) return "normal";
  if (entropy <= 5.5) return "high";
  return "very_high";
}

function decodeSingleLayer(str: string): string {
  try {
    return decodeURIComponent(str);
  } catch {
    // Decode valid %XX sequences selectively when malformed '%' characters exist
    return str.replace(/(?:%[0-9A-Fa-f]{2})+/g, match => {
      try {
        return decodeURIComponent(match);
      } catch {
        return match;
      }
    });
  }
}

export function safeDecodeUri(str: string, maxDepth = 3): string {
  if (!str) return "";
  let current = str;
  for (let i = 0; i < maxDepth; i++) {
    const decoded = decodeSingleLayer(current);
    if (decoded === current) break;
    current = decoded;
  }
  return current;
}

export function detectEncodingDepth(str: string): number {
  if (!str) return 0;
  let depth = 0;
  let current = str;
  for (let i = 0; i < 3; i++) {
    const decoded = decodeSingleLayer(current);
    if (decoded === current) break;
    depth++;
    current = decoded;
  }
  return depth;
}

export function specialCharDensity(str: string): number {
  if (!str) return 0.0;
  const matches = str.match(/['"<>(){}[\];|&$`\\!@#%^*=+~]/g);
  return matches ? matches.length / str.length : 0.0;
}

export function densityBucket(density: number): string {
  if (density <= 0.05) return "low";
  if (density <= 0.15) return "normal";
  if (density <= 0.3) return "high";
  return "very_high";
}

export function requestToText(req: RequestInput): string {
  const isDirectPayloadOnly = !req.method && !req.path && !req.headers && !req.params;
  const method = req.method ? req.method.toUpperCase() : isDirectPayloadOnly ? "POST" : "GET";
  const path = req.path || (isDirectPayloadOnly ? "/api/submit" : "/");
  const body = req.body || "";
  const userAgent =
    req.userAgent ||
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
  const params = req.params || {};
  const headers = req.headers || {};

  const parts: string[] = [];

  parts.push(`METHOD:${method}`);
  parts.push(`PATH:${path}`);

  // Path depth
  const depth = (path.match(/\//g) || []).length;
  parts.push(`DEPTH:${depth}`);

  // Params count
  const paramKeys = Object.keys(params);
  if (paramKeys.length > 0) {
    parts.push(`PARAMS:${paramKeys.length}`);
  }

  // User Agent
  if (userAgent) {
    const uaLower = userAgent.toLowerCase();
    const scanners = [
      "sqlmap",
      "nikto",
      "zgrab",
      "nmap",
      "wpscan",
      "dirbuster",
      "gobuster",
      "nuclei",
      "acunetix",
      "burp"
    ];
    const bots = [
      "bot",
      "crawler",
      "curl",
      "python",
      "java",
      "wget",
      "go-http",
      "libwww",
      "perl",
      "mechanize",
      "axios",
      "node-fetch",
      "ruby"
    ];
    const browsers = ["mozilla", "chrome", "safari", "firefox", "edge", "opera"];

    let uaType = "unknown";
    if (scanners.some(s => uaLower.includes(s))) {
      uaType = "scanner";
    } else if (bots.some(b => uaLower.includes(b))) {
      uaType = "bot";
    } else if (browsers.some(b => uaLower.includes(b))) {
      uaType = "browser";
    }
    parts.push(`UA_TYPE:${uaType}`);
  }

  // Body analysis
  if (body) {
    let size = "large";
    if (body.length < 100) size = "tiny";
    else if (body.length < 500) size = "small";
    else if (body.length < 2000) size = "medium";
    parts.push(`BODY_SIZE:${size}`);
  }

  // Headers analysis
  const headerKeys = Object.keys(headers);
  if (headerKeys.length > 0) {
    parts.push(`HEADERS:${headerKeys.length}`);
    for (const [name, val] of Object.entries(headers)) {
      if (!val) continue;
      const lower = name.toLowerCase();
      if (lower === "referer" || lower === "referrer") parts.push("HAS_REFERER");
      if (lower === "content-type" && val.includes("xml")) parts.push("HAS_XML_CONTENT");
      if (lower === "content-type" && val.includes("json")) parts.push("HAS_JSON_CONTENT");
    }
  }

  // Combined text for detection
  const headerValues = Object.values(headers).filter(Boolean).join(" ");
  const paramValues = Object.values(params).map(v => String(v)).join(" ");
  const combined = `${path} ${body} ${paramValues} ${userAgent} ${headerValues}`;
  const decodedCombined = safeDecodeUri(combined, 3);

  // Advanced features
  const entropy = calculateEntropy(combined);
  parts.push(`ENTROPY:${entropyBucket(entropy)}`);

  const encodingDepth = detectEncodingDepth(combined);
  if (encodingDepth > 0) {
    parts.push(`ENCODING:${encodingDepth}`);
  }

  const density = specialCharDensity(decodedCombined);
  parts.push(`SPECIAL_DENSITY:${densityBucket(density)}`);

  // Attack Pattern Flags (purely feature enrichment for Model2Vec embedding)
  if (
    /\b(select|insert|update|delete|drop|union|or\s+['"\d]|and\s+['"\d]|--|'|;|\bwhere\b|\bfrom\b|\bsleep\s*\(|waitfor|benchmark|pg_sleep|extractvalue|updatexml)/i.test(
      decodedCombined
    )
  ) {
    parts.push("FLAG:SQL_KEYWORDS");
  }

  if (
    /(<script|javascript:|onerror|onload|onmouseover|onfocus|onclick|alert\s*\(|prompt\s*\(|confirm\s*\(|<svg|<img[^>]+on\w+=|<iframe|<body[^>]+on\w+=|expression\s*\(|eval\s*\()/i.test(
      decodedCombined
    )
  ) {
    parts.push("FLAG:XSS_PATTERN");
  }

  if (/(\.\.[/\\])/i.test(decodedCombined)) {
    parts.push("FLAG:PATH_TRAVERSAL");
  }

  if (
    /(\||;|`|\$\(|&&|\|\||>\s*\/|<\s*\/|\bcat\b|\bls\b|\bwhoami\b|\bid\b|\bping\b|\bnc\b|\bcurl\b|\bwget\b)/i.test(
      decodedCombined
    )
  ) {
    parts.push("FLAG:CMD_INJECTION");
  }

  if (
    /(169\.254\.169\.254|metadata\.google|127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]|file:\/\/|gopher:\/\/|dict:\/\/)/i.test(
      decodedCombined
    )
  ) {
    parts.push("FLAG:SSRF_PATTERN");
  }

  if (/(__proto__|constructor\s*[.\[]\s*prototype)/i.test(decodedCombined)) {
    parts.push("FLAG:PROTOTYPE_POLLUTION");
  }

  // Payload snippet
  const payloadParts: string[] = [];
  if (body) payloadParts.push(body);
  if (paramValues) payloadParts.push(paramValues);
  const referer = headers["Referer"] || headers["referer"];
  if (referer) payloadParts.push(`REFERER:${referer}`);

  const payload = payloadParts.join(" ");
  if (payload) {
    parts.push(`PAYLOAD:${payload.slice(0, 500)}`);
  }

  return parts.join(" ");
}
