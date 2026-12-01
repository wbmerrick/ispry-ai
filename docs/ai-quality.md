# Spry AI quality

Spry answers through the Vercel AI Gateway only. Two checks sit beside that call: a deterministic red-flag screen, and a small eval set you can run when a gateway key is available.

The red-flag list was **Approved by the practice physician on 2026-11-28**. See `docs/red-flags.md`.

## What is stored on the Akute task

Every filed intake adds one non-clinical line:

`Spry metadata (non-clinical): model <id>; prompt <version>; prompt_sha256 <hex>.`

- **Model id** — the gateway model that actually wrote the reply (`X-Spry-Model` on the Spry response). The browser sends it back as `spry_model`. The server keeps it only if it is one of `SPRY_MODELS` in `api/spry.js`. Anything else is replaced with the first model in that list, which is the one Spry tries first.
- **Prompt version** — the constant `SPRY_PROMPT_VERSION` (`spry-intake-2026-12-01`). Bump it when the instructions change.
- **Hash** — SHA-256 of the system prompt string Spry sends. An edit that forgets the version bump still changes this hash.

The line is not a diagnosis. It is not copied into the physician email. Resend has no BAA, so that email stays free of symptoms, rule names, and this is not a place for chart text.

## Eval set

`scripts/evals/*.json` are invented cases. They are not patients, and they have no names, emails, or phone numbers. Each file says what the red-flag screen should return (`outcome` and `rules`) and, where the system prompt already requires it, what triage token the model should use (`emergency` with 911, `crisis` with 988, or `continue` with no `[EMERGENCY]`).

Infant fever and age under 18 are asserted on the rule screen only. The model prompt does not list those as `[EMERGENCY]` tokens, and the server blocks them either way.

## Run

```bash
npm run eval:spry
```

That is `node scripts/eval-spry.js`.

- If `AI_GATEWAY_API_KEY` is set, the script screens every case, then sends it to the gateway with the same system prompt and the first Spry model (`temperature` 0). A red-flag miss or a triage miss exits 1.
- If the key is missing, the script prints `eval:spry skipped: AI_GATEWAY_API_KEY is not set` and exits 0. CI runs this step without the key, so the job stays green. It does not fall back to `VERCEL_OIDC_TOKEN` and it does not call the network.
- The script does not print the key. On a gateway error it prints the HTTP status, not the response body.

`node --test api/*.test.js` checks the same fixtures against the red-flag screen without a key, so a bad fixture fails in CI even though the model call is skipped.
