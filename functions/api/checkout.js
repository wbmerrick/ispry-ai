// Public Stripe links for the Pages site. Same payload as api/checkout.js.
// No patient data. An empty object made the footer keep its built-in links
// and made this route look broken next to the Worker.
import { json } from "../../cloudflare/lib.js";
import { checkoutPayload } from "../../api/checkout.js";

export function onRequestGet({ env }) {
  return json(checkoutPayload(env || {}));
}

export function onRequest() {
  return json({ error: "GET only" }, 405);
}
