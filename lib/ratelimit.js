import { userHash } from "./admin.js";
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


// Non-admin monthly limit (Thio 2026-12-31): 1 generation per month (30 days)
// (MYWG or FPWG counts as the one). Durable Redis claim, fail-closed
// when Redis is unconfigured/unreachable — no durable store, no key.
export const MONTH_MS = 30 * 86_400_000;
export const userRegHash = (userId, env) => userHash(userId, env);
const monthKey = (userId, env) => `mysub:reg:user:${userRegHash(userId, env)}:month`;
const extraKey = (hash) => `mysub:reg:user:${hash}:extra`;
/** Approved extra generations (Buy More, Thio 2027-01-01). */
export async function grantExtraCredit(hash, env, fetchImpl = fetch) {
  const cfg = redisEnv(env); if (!cfg || !/^[0-9a-f]{16}$/.test(hash)) return null;
  try { const out = await redisPipeline(cfg, [["INCR", extraKey(hash)]], fetchImpl);
    return out ? Number(out[0]) : null; } catch { return null; }
}
export async function extraCredits(userId, env, fetchImpl = fetch) {
  const cfg = redisEnv(env); if (!cfg) return 0;
  try { const out = await redisPipeline(cfg,
    [["GET", extraKey(userRegHash(userId, env))]], fetchImpl);
    return Math.max(0, Number(out?.[0]) || 0); } catch { return 0; }
}
async function redisPipeline(cfg, commands, fetchImpl) {
  const res = await fetchImpl(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify(commands), signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return null;
  const out = await res.json();
  if (!Array.isArray(out) || out.some((r) => r?.error)) return null;
  return out.map((r) => r?.result);
}
/** Claim this month's generation slot.
 * {ok:true} | {ok:false, reason:"monthly", nextAt} |
 * {ok:false, reason:"unavailable"} (fail-closed). */
export async function claimMonthly(userId, env, fetchImpl = fetch, now = Date.now()) {
  const cfg = redisEnv(env);
  if (!cfg) return { ok: false, reason: "unavailable" };
  const key = monthKey(userId, env);
  try {
    const out = await redisPipeline(cfg,
      [["SET", key, String(now), "NX", "EX", Math.floor(MONTH_MS / 1000)]], fetchImpl);
    if (!out) return { ok: false, reason: "unavailable" };
    if (out[0] === "OK") return { ok: true, via: "monthly", nextAt: now + MONTH_MS };
    // Approved extra credit bypasses monthly claim (serialized via short lock
    // so concurrent requests cannot race DECR/INCR into negative balances).
    const h = userRegHash(userId, env);
    const eKey = extraKey(h);
    const lockKey = `${eKey}:lock`;
    const lock = await redisPipeline(cfg, [["SET", lockKey, "1", "NX", "EX", 10]], fetchImpl);
    if (lock && lock[0] === "OK") {
      try {
        const bal = await redisPipeline(cfg, [["GET", eKey]], fetchImpl);
        if (bal && Number(bal[0]) > 0) {
          const dec = await redisPipeline(cfg, [["DECR", eKey]], fetchImpl);
          if (dec && Number(dec[0]) >= 0)
            return { ok: true, via: "extra", credits: Number(dec[0]) };
          if (dec) await redisPipeline(cfg, [["INCR", eKey]], fetchImpl);
        }
      } finally {
        await redisPipeline(cfg, [["DEL", lockKey]], fetchImpl).catch(() => null);
      }
    }
    const cur = await redisPipeline(cfg, [["GET", key], ["PTTL", key]], fetchImpl);
    if (!cur) return { ok: false, reason: "unavailable" };
    const claimedAt = Number(cur[0]);
    const ttl = Number(cur[1]);
    const nextAt = Number.isFinite(claimedAt) && claimedAt > 0
      ? claimedAt + MONTH_MS
      : Number.isFinite(ttl) && ttl > 0 ? now + ttl : now + MONTH_MS;
    return { ok: false, reason: "monthly", nextAt };
  } catch { return { ok: false, reason: "unavailable" }; }
}
/** Release a claim (generation delivered nothing). Best effort. */
export async function releaseMonthly(userId, env, fetchImpl = fetch, via = "monthly") {
  const cfg = redisEnv(env);
  if (!cfg) return false;
  try {
    const cmd = via === "extra"
      ? ["INCR", extraKey(userRegHash(userId, env))] : ["DEL", monthKey(userId, env)];
    const out = await redisPipeline(cfg, [cmd], fetchImpl);
    return out !== null;
  } catch { return false; }
}
