import { handleInterest } from "../../cloudflare/interest.js";
export const onRequest = (ctx) => handleInterest("clinician", ctx);
