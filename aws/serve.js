// Local stand-in for CloudFront + Lambda. Serves public/, applies the same
// generated edge functions as the AWS stack, and calls the Lambda adapter
// for /api/*. HTTP only, so Strict-Transport-Security is left off (production
// CloudFront is HTTPS and sends it). No secrets are loaded.

import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { handler as lambdaHandler } from "./lambda.js";
import {
  PUBLIC_DIR,
  publicPaths,
  runFunction,
  shortSecurityHeaders,
  viewerRequestCode,
  viewerResponseCode,
} from "./edge.js";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".ico": "image/x-icon",
};

let ready;

function loadCodes() {
  ready ||= (async () => ({
    requestCode: viewerRequestCode(await publicPaths()),
    responseCode: viewerResponseCode(),
  }))();
  return ready;
}

function flatHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    out[String(key).toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return out;
}

function cfHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) out[key] = { value: String(value) };
  return out;
}

function fromCfHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (value && value.value != null) out[key] = String(value.value);
  }
  return out;
}

function queryObject(searchParams) {
  const qs = {};
  for (const [key, value] of searchParams) {
    if (!qs[key]) qs[key] = { value, multiValue: [{ value }] };
    else qs[key].multiValue.push({ value });
  }
  return qs;
}

function applyShort(headers, https) {
  for (const header of shortSecurityHeaders()) {
    if (header.key.toLowerCase() === "strict-transport-security" && !https) continue;
    headers[header.key.toLowerCase()] = String(header.value);
  }
}

function contentType(uri) {
  return TYPES[path.extname(uri).toLowerCase()] || "application/octet-stream";
}

function safeFile(uri) {
  let decoded;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    return "";
  }
  if (decoded.includes("\0")) return "";
  const abs = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (abs !== PUBLIC_DIR && !abs.startsWith(`${PUBLIC_DIR}${path.sep}`)) return "";
  return abs;
}

/**
 * @param {{ method?: string, url?: string, headers?: Record<string, string>, body?: Buffer, https?: boolean }} req
 * @returns {Promise<{ status: number, headers: Record<string, string>, body: Buffer }>}
 */
export async function handleRequest(req) {
  const method = String(req.method || "GET").toUpperCase();
  const parsed = new URL(req.url || "/", "https://ispry.ai");
  const headers = flatHeaders(req.headers);
  const https = Boolean(req.https);
  const { requestCode, responseCode } = await loadCodes();

  if (parsed.pathname.startsWith("/api/")) {
    const body = req.body && req.body.length ? req.body : Buffer.alloc(0);
    const sourceIp = headers["cloudfront-viewer-address"] ? "" : "127.0.0.1";
    const out = await lambdaHandler({
      rawPath: parsed.pathname,
      rawQueryString: parsed.search.replace(/^\?/, ""),
      headers,
      body: body.length ? body.toString("base64") : undefined,
      isBase64Encoded: body.length > 0,
      requestContext: { http: { method, path: parsed.pathname, sourceIp } },
    }, {}, { skipSecrets: true });
    let status = out.statusCode;
    const responseHeaders = { ...(out.headers || {}) };
    if (out.cookies?.length) responseHeaders["set-cookie"] = out.cookies.join("\n");
    const buf = Buffer.from(out.body || "", out.isBase64Encoded ? "base64" : "utf8");
    if (status < 400) {
      const viewed = runFunction(responseCode, {
        request: { uri: parsed.pathname, headers: {} },
        response: { statusCode: status, statusDescription: "OK", headers: cfHeaders(responseHeaders) },
      });
      status = viewed.statusCode;
      Object.assign(responseHeaders, fromCfHeaders(viewed.headers));
    }
    applyShort(responseHeaders, https);
    return { status, headers: responseHeaders, body: method === "HEAD" ? Buffer.alloc(0) : buf };
  }

  const routed = runFunction(requestCode, {
    request: {
      uri: parsed.pathname,
      querystring: queryObject(parsed.searchParams),
      headers: cfHeaders(headers),
    },
  });
  if (routed.statusCode) {
    const responseHeaders = fromCfHeaders(routed.headers);
    applyShort(responseHeaders, https);
    return { status: routed.statusCode, headers: responseHeaders, body: Buffer.alloc(0) };
  }

  const uri = routed.uri || parsed.pathname;
  const file = safeFile(uri);
  let status = 200;
  let buf = Buffer.alloc(0);
  const responseHeaders = { "content-type": contentType(uri) };
  try {
    if (!file) throw new Error("outside");
    buf = await readFile(file);
  } catch {
    status = 404;
    responseHeaders["content-type"] = "text/html; charset=utf-8";
    buf = await readFile(path.join(PUBLIC_DIR, "404.html"));
  }
  if (status < 400) {
    const viewed = runFunction(responseCode, {
      request: { uri, headers: routed.headers || {} },
      response: { statusCode: status, statusDescription: "OK", headers: cfHeaders(responseHeaders) },
    });
    status = viewed.statusCode;
    Object.assign(responseHeaders, fromCfHeaders(viewed.headers));
  }
  applyShort(responseHeaders, https);
  return { status, headers: responseHeaders, body: method === "HEAD" ? Buffer.alloc(0) : buf };
}

function listen(port = Number(process.env.PORT || 4173)) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const out = await handleRequest({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks),
        https: false,
      });
      res.writeHead(out.status, out.headers);
      res.end(out.body);
    } catch (err) {
      console.error(JSON.stringify({ serve: "failed", error: err?.name || "Error" }));
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("failed");
    }
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`http://127.0.0.1:${port}`);
  });
  return server;
}

if (process.argv[1] && process.argv[1].endsWith(`${path.sep}serve.js`)) listen();
