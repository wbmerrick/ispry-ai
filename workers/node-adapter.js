// Calls an existing Vercel Node handler `(req, res)` from a Fetch API Request.
// Handlers keep reading process.env and writing res.setHeader / res.end / res.write.

const MAX_BODY = 1_048_576;

function encodeChunk(chunk) {
  if (chunk == null) return null;
  if (typeof chunk === "string") return new TextEncoder().encode(chunk);
  if (chunk instanceof Uint8Array) return chunk;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return new TextEncoder().encode(String(chunk));
}

function headersFromNode(headerMap) {
  const headers = new Headers();
  for (const { name, value } of headerMap.values()) {
    headers.set(name, value);
  }
  return headers;
}

/**
 * Copy string bindings onto process.env. Workers with a compatibility date
 * on or after 2025-04-01 already do this. The copy keeps the same handlers
 * working in node:test, where that runtime is not present. Bindings that are
 * not strings (the ASSETS fetcher) are skipped.
 */
export function applyProcessEnv(env) {
  if (!env || typeof env !== "object") return;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") process.env[key] = value;
  }
}

export function buildNodeReq(request, body) {
  const url = new URL(request.url);
  const headers = {};
  for (const [key, value] of request.headers) {
    headers[key.toLowerCase()] = value;
  }
  const cfIp = String(request.headers.get("cf-connecting-ip") || "").trim();
  if (cfIp) headers["x-real-ip"] = cfIp;
  if (!headers["x-forwarded-proto"]) headers["x-forwarded-proto"] = url.protocol.replace(":", "");
  if (!headers["x-request-id"]) {
    const ray = String(request.headers.get("cf-ray") || "").trim();
    if (ray) headers["x-request-id"] = ray;
  }
  const query = {};
  for (const [key, value] of url.searchParams) query[key] = value;
  return {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers,
    query,
    body,
  };
}

async function readBody(request) {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0) return undefined;
  if (buf.byteLength > MAX_BODY) return { tooLarge: true };
  const text = new TextDecoder().decode(buf);
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    try {
      return { body: JSON.parse(text) };
    } catch {
      return { body: text };
    }
  }
  return { body: text };
}

function jsonResponse(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Run a Vercel-style handler and return a Fetch Response.
 * res.write starts a stream. res.end finishes it. A thrown error becomes
 * `{ error: "failed" }` with no exception text, so a message cannot leak.
 */
export async function invokeNodeHandler(handler, request) {
  const parsed = await readBody(request);
  if (parsed?.tooLarge) return jsonResponse(413, { error: "too_large" });
  const req = buildNodeReq(request, parsed?.body);

  return new Promise((resolve) => {
    let statusCode = 200;
    const headerMap = new Map();
    let ended = false;
    let streaming = false;
    let controller = null;
    const pending = [];
    let closed = false;

    function flushStream() {
      if (!controller) return;
      for (const part of pending) controller.enqueue(part);
      pending.length = 0;
      if (closed) controller.close();
    }

    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(value) {
        statusCode = Number(value) || 200;
      },
      setHeader(name, value) {
        const key = String(name);
        headerMap.set(key.toLowerCase(), { name: key, value: String(value) });
      },
      getHeader(name) {
        return headerMap.get(String(name).toLowerCase())?.value;
      },
      write(chunk) {
        if (ended) return false;
        const bytes = encodeChunk(chunk);
        if (!bytes || bytes.byteLength === 0) return true;
        if (!streaming) {
          streaming = true;
          const stream = new ReadableStream({
            start(c) {
              controller = c;
              flushStream();
            },
          });
          resolve(new Response(stream, { status: statusCode, headers: headersFromNode(headerMap) }));
        }
        if (controller) controller.enqueue(bytes);
        else pending.push(bytes);
        return true;
      },
      end(chunk) {
        if (ended) return;
        ended = true;
        if (chunk != null && chunk !== "") {
          const bytes = encodeChunk(chunk);
          if (streaming) {
            if (bytes && bytes.byteLength) {
              if (controller) controller.enqueue(bytes);
              else pending.push(bytes);
            }
          } else if (bytes && bytes.byteLength) {
            const status = statusCode;
            const body = status === 204 || status === 205 || status === 304 ? null : bytes;
            resolve(new Response(body, { status, headers: headersFromNode(headerMap) }));
            return;
          }
        }
        if (streaming) {
          closed = true;
          flushStream();
          return;
        }
        const status = statusCode;
        resolve(new Response(null, { status, headers: headersFromNode(headerMap) }));
      },
    };

    Promise.resolve()
      .then(() => handler(req, res))
      .then(() => {
        if (!ended) res.end();
      })
      .catch((err) => {
        const path = req.url.split("?")[0];
        console.error(JSON.stringify({ route: path, error: err?.name || "Error" }));
        if (streaming) {
          try {
            controller?.error(err?.name || "Error");
          } catch {
            /* stream already closed */
          }
          return;
        }
        if (!ended) {
          ended = true;
          resolve(jsonResponse(500, { error: "failed" }));
        }
      });
  });
}

export { MAX_BODY };
