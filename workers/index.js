// Route modules load on the first request, after string bindings are copied
// onto process.env. A few handlers read an optional setting once at that
// moment (AKUTE_BASE_URL, VISIT_CAP, Spry voice defaults). On Cloudflare,
// compatibility dates on or after 2025-04-01 also fill process.env from
// secrets. Dates on or after 2026-08-04 already enable nodejs_compat.

import { applyProcessEnv } from "./node-adapter.js";

let appPromise;

function app() {
  appPromise ||= import("./dispatch.js");
  return appPromise;
}

export default {
  async fetch(request, env, ctx) {
    void ctx;
    applyProcessEnv(env);
    const { handleFetch } = await app();
    return handleFetch(request, env);
  },
  async scheduled(controller, env, ctx) {
    void ctx;
    applyProcessEnv(env);
    const { handleScheduled } = await app();
    return handleScheduled(controller, env);
  },
};
