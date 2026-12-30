// Durable global registration counter via Upstash Redis REST
// (free tier, no card). Activated only when env vars exist:
//   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
//   (or Vercel Marketplace KV names KV_REST_API_URL/TOKEN)
// Without them, callers fall back to the in-memory per-instance cap.
// When configured but unreachable: fail CLOSED (block generation)
// rather than silently losing the global ceiling.
export const GLOBAL_PER_HOUR = 30; // registrations, all users
export const USER_PER_DAY = 10; // registrations per user per day

function redisEnv(env) {
  const url = env?.UPSTASH_REDIS_REST_URL || env?.KV_REST_API_URL;
  const token = env?.UPSTASH_REDIS_REST_TOKEN || env?.KV_REST_API_TOKEN;
  return url && token ? { url: String(url).replace(/\/$/, ""), token } : null;
}
export function durableConfigured(env) { return redisEnv(env) !== null; }

/**
 * Atomically count `cost` registrations (MYWG=1).
 * Returns {ok:true} | {ok:false, reason:"global"|"user"|"unavailable"}
 * | {ok:true, durable:false} when not configured.
 */
export async function checkDurableLimit(userId, cost, env, fetchImpl = fetch, now = Date.now()) {
  const cfg = redisEnv(env);
  if (!cfg) return { ok: true, durable: false };
  const hour = Math.floor(now / 3_600_000);
  const day = Math.floor(now / 86_400_000);
  const gKey = `mysub:reg:hour:${hour}`;
  const uKey = `mysub:reg:user:${String(userId ?? "unknown")}:day:${day}`;
  try {
    const res = await fetchImpl(`${cfg.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify([
        ["INCRBY", gKey, cost], ["EXPIRE", gKey, 3600, "NX"],
        ["INCRBY", uKey, cost], ["EXPIRE", uKey, 86400, "NX"],
      ]),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { ok: false, reason: "unavailable", durable: true };
    const out = await res.json();
    const global = Number(out?.[0]?.result);
    const user = Number(out?.[2]?.result);
    if (!Number.isFinite(global) || !Number.isFinite(user)) {
      return { ok: false, reason: "unavailable", durable: true };
    }
    if (global > GLOBAL_PER_HOUR) return { ok: false, reason: "global", durable: true };
    if (user > USER_PER_DAY) return { ok: false, reason: "user", durable: true };
    return { ok: true, durable: true, global, user };
  } catch {
    return { ok: false, reason: "unavailable", durable: true };
  }
}

// Best-effort per-user cooldown (60s). Serverless instances are
// ephemeral, so this throttles casual abuse, not a hard limit.
const COOLDOWN_MS = 60_000;
const lastGenerated = new Map();
export function checkCooldown(userId, now = Date.now()) {
  const key = String(userId ?? "unknown");
  const last = lastGenerated.get(key);
  if (last && now - last < COOLDOWN_MS)
    return Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
  lastGenerated.set(key, now);
  if (lastGenerated.size > 1000)
    for (const [k, ts] of lastGenerated) if (now - ts >= COOLDOWN_MS) lastGenerated.delete(k);
  return 0;
}
export function _resetCooldowns() { lastGenerated.clear(); }
