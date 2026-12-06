import { handleInterest } from "../../cloudflare/interest.js";
export const onRequest = (ctx) => handleInterest("employer", ctx);
