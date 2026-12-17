// Load /ispry/* SecureString parameters into process.env on a cold start.
// Missing parameters are skipped. A value already set on the function wins.
// Failures are logged by error name only. Parameter values are never logged.

import { GetParametersByPathCommand, SSMClient } from "@aws-sdk/client-ssm";

const NAME = /^[A-Z][A-Z0-9_]*$/;
let failedAt = 0;

export function parameterName(path) {
  const parts = String(path || "").split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

export function prefixPath(prefix) {
  let p = String(prefix || "").trim();
  if (!p) return "";
  if (!p.startsWith("/")) p = `/${p}`;
  if (!p.endsWith("/")) p += "/";
  return p;
}

/** Copy parameters onto env. Returns how many were applied. Does not log values. */
export function applyParameterList(env, parameters) {
  let applied = 0;
  for (const item of parameters || []) {
    const name = parameterName(item?.Name);
    if (!NAME.test(name)) continue;
    if (String(env[name] || "").trim()) continue;
    if (typeof item.Value !== "string" || !item.Value) continue;
    env[name] = item.Value;
    applied += 1;
  }
  return applied;
}

async function loadFromSsm(env, prefix) {
  const client = new SSMClient({ region: env.AWS_REGION || env.AWS_DEFAULT_REGION || "us-east-2" });
  const path = prefixPath(prefix);
  let token;
  let applied = 0;
  do {
    const out = await client.send(new GetParametersByPathCommand({
      Path: path,
      Recursive: false,
      WithDecryption: true,
      MaxResults: 10,
      NextToken: token,
    }));
    applied += applyParameterList(env, out.Parameters);
    token = out.NextToken;
  } while (token);
  return applied;
}

export async function ensureSecrets(env = process.env) {
  const prefix = String(env.ISPRY_SSM_PREFIX || "").trim();
  if (!prefix) return 0;
  if (env.__isprySecretsLoaded === "1") return 0;
  if (failedAt && Date.now() - failedAt < 5000) return 0;
  try {
    const applied = await loadFromSsm(env, prefix);
    env.__isprySecretsLoaded = "1";
    failedAt = 0;
    return applied;
  } catch (err) {
    failedAt = Date.now();
    console.error(JSON.stringify({ secrets: "ssm_failed", error: err?.name || "Error" }));
    return 0;
  }
}
