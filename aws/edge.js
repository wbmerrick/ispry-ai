// CloudFront Functions generated from vercel.json and the files in public/.
// vercel.json stays the source for redirects, response headers, and crons.
// Each function must stay under CloudFront's 10 KB limit, so redirects and
// headers are split across two functions. The long Content-Security-Policy
// does not fit in a CloudFront response headers policy (1,783 characters).

import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vercel from "../vercel.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PUBLIC_DIR = path.join(root, "public");
export const FUNCTION_LIMIT = 10 * 1024;

const SHORT_SECURITY = new Set([
  "x-content-type-options",
  "referrer-policy",
  "x-frame-options",
  "permissions-policy",
  "strict-transport-security",
]);

export function patternToRegExp(pattern) {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith("(.*)", i)) {
      source += "(.*)";
      i += 3;
      continue;
    }
    const c = pattern[i];
    source += /[\\^$+?.()|[\]{}]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`${source}$`);
}

export function redirectMap(redirects = vercel.redirects || []) {
  const out = {};
  for (const rule of redirects) out[rule.source] = rule.destination;
  return out;
}

/** Header groups the viewer-response function applies (CSP, cache, robots). */
export function edgeHeaderGroups(groups = vercel.headers || []) {
  return groups.map((group) => ({
    source: group.source,
    headers: (group.headers || []).filter((header) => !SHORT_SECURITY.has(String(header.key || "").toLowerCase())),
  })).filter((group) => group.headers.length);
}

/** Short security headers. A response headers policy sets these on every response, including errors. */
export function shortSecurityHeaders(groups = vercel.headers || []) {
  const catchAll = groups.find((group) => group.source === "/(.*)");
  return (catchAll?.headers || []).filter((header) => SHORT_SECURITY.has(String(header.key || "").toLowerCase()));
}

/** Paths vercel.json marks immutable, as CloudFront path patterns. */
export function immutablePathPatterns(groups = vercel.headers || []) {
  const out = [];
  for (const group of groups) {
    const cache = (group.headers || []).find((header) => String(header.key).toLowerCase() === "cache-control");
    if (!cache || !/immutable|max-age=31536000/.test(String(cache.value))) continue;
    if (group.source.includes("(.*)")) out.push(group.source.replace("(.*)", "*"));
    else out.push(group.source);
  }
  return out;
}

export async function publicPaths(dir = PUBLIC_DIR) {
  const out = [];
  async function walk(current, base) {
    for (const name of await readdir(current)) {
      const abs = path.join(current, name);
      const rel = `${base}/${name}`;
      const info = await stat(abs);
      if (info.isDirectory()) await walk(abs, rel);
      else out.push(rel);
    }
  }
  await walk(dir, "");
  out.sort();
  return out;
}

function jsString(value) {
  return JSON.stringify(value);
}

/**
 * Viewer-request function for the S3 behaviors.
 * Redirects from vercel.json (308), `/` → `/index.html`, unknown paths →
 * `/404.html` with a marker the response function turns into HTTP 404.
 */
export function viewerRequestCode(files) {
  const fileMap = {};
  for (const file of files) fileMap[file] = 1;
  return `function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var bare = uri;
  if (bare.length > 1 && bare.charAt(bare.length - 1) === "/") bare = bare.substring(0, bare.length - 1);
  var dest = REDIRECTS[bare];
  if (dest) {
    var loc = dest + query(request.querystring, dest);
    return { statusCode: 308, statusDescription: "Permanent Redirect", headers: { location: { value: loc } } };
  }
  if (uri === "/") request.uri = "/index.html";
  else if (FILES[uri] !== 1) {
    request.uri = "/404.html";
    request.headers["x-ispry-not-found"] = { value: "1" };
  }
  return request;
}
function query(qs, dest) {
  var parts = [];
  for (var key in qs) {
    if (!Object.prototype.hasOwnProperty.call(qs, key)) continue;
    var item = qs[key];
    var values = item.multiValue || [item];
    for (var i = 0; i < values.length; i++) {
      var v = values[i] && values[i].value != null ? values[i].value : "";
      parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(v));
    }
  }
  if (!parts.length) return "";
  return (dest.indexOf("?") === -1 ? "?" : "&") + parts.join("&");
}
var REDIRECTS = ${jsString(redirectMap())};
var FILES = ${jsString(fileMap)};
`;
}

/** Viewer-response function: CSP, cache, and robots from vercel.json, plus real 404s. */
export function viewerResponseCode() {
  const rules = edgeHeaderGroups().map((group) => ({
    source: patternToRegExp(group.source).source,
    headers: group.headers.map((header) => [header.key, String(header.value)]),
  }));
  // RegExp.source already escapes "/" so the result can sit inside /.../.
  const body = rules.map((rule) => `  { re: /${rule.source}/, headers: ${jsString(rule.headers)} }`).join(",\n");
  return `function handler(event) {
  var response = event.response;
  var request = event.request;
  var headers = response.headers;
  var uri = request.uri || "/";
  var marker = request.headers["x-ispry-not-found"];
  if (marker && marker.value === "1") {
    response.statusCode = 404;
    response.statusDescription = "Not Found";
  }
  var rules = RULES;
  for (var i = 0; i < rules.length; i++) {
    if (!rules[i].re.test(uri)) continue;
    var list = rules[i].headers;
    for (var j = 0; j < list.length; j++) {
      headers[list[j][0].toLowerCase()] = { value: list[j][1] };
    }
  }
  if ((response.statusCode === 404 || uri === "/404.html") && !headers["x-robots-tag"]) {
    headers["x-robots-tag"] = { value: "noindex" };
  }
  return response;
}
var RULES = [
${body}
];
`;
}

export function runFunction(code, event) {
  const fn = new Function(`${code}\nreturn handler;`)();
  return fn(event);
}
