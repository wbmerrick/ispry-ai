// Pages serves this file at /api/health. The Worker in workers/ is not what
// the current Cloudflare project runs, so a missing file here is an HTML 404.
import { json } from "../../cloudflare/lib.js";
import { healthReport } from "../../api/_lib/health-report.js";

export function onRequest({ request, env }) {
  const method = request.method;
  if (method !== "GET" && method !== "HEAD") return json({ error: "GET only" }, 405);
  if (method === "HEAD") {
    return new Response(null, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return json(healthReport(env || {}));
}
