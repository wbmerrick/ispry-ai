// Free site: no payments before launch. The footer script asks for Stripe links
// and keeps the built-in ones when this returns none.
import { json } from "../../cloudflare/lib.js";

export function onRequestGet() {
  return json({});
}
