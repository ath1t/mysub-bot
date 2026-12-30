// Admin panel + issuance registry (Upstash Redis REST, same env as
// ratelimit.js). SECURITY: no private keys / access tokens are ever
// stored — only a random issuance ID, type, timestamp, HMAC-hashed
// user id, endpoint, status. Terminate therefore CANNOT remotely kill
// an already-delivered conf (Cloudflare credentials are discarded at
// issuance; storing them encrypted was rejected — a Redis+key leak
// would hand over every user's account). Terminate = registry revoke
// + ban that user from reissue. Labelled as such in panel/README.
import { createHmac, randomBytes } from "node:crypto";

export const SERVICES = ["global", "cfwg", "mywg", "freeport"];

export function parseAdminIds(env) {
  return new Set(String(env?.ADMIN_IDS || "").split(/[,\s]+/)
    .map((s) => s.trim()).filter((s) => /^\d+$/.test(s)));
}
export function isAdmin(userId, env) {
  if (userId == null) return false;
  return parseAdminIds(env).has(String(userId)); // fail-closed if unset
}

function redisEnv(env) {
  const url = env?.UPSTASH_REDIS_REST_URL || env?.KV_REST_API_URL;
  const token = env?.UPSTASH_REDIS_REST_TOKEN || env?.KV_REST_API_TOKEN;
  return url && token ? { url: String(url).replace(/\/$/, ""), token } : null;
}
export function registryConfigured(env) { return redisEnv(env) !== null; }

/** Pipeline commands; returns array of results or null on failure. */
export async function redis(env, commands, fetchImpl = fetch) {
  const cfg = redisEnv(env);
  if (!cfg) return null;
  try {
    const res = await fetchImpl(`${cfg.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify(commands), signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const out = await res.json();
    if (!Array.isArray(out) || out.some((r) => r?.error)) return null;
    return out.map((r) => r?.result);
  } catch { return null; }
}

export function userHash(userId, env) {
  const salt = env?.WEBHOOK_SECRET || env?.BOT_TOKEN || "mysub";
  return createHmac("sha256", String(salt)).update(String(userId ?? "unknown"))
    .digest("hex").slice(0, 16);
}

/** Record one issuance. Returns short ID or null (registry off/down). */
export async function recordIssuance(env, { type, userId, endpoint }, fetchImpl = fetch, now = Date.now()) {
  if (!registryConfigured(env)) return null;
  const id = randomBytes(4).toString("hex");
  const item = { id, type, ts: now, user: userHash(userId, env),
    endpoint: String(endpoint || "").slice(0, 80), status: "active" };
  const out = await redis(env, [
    ["SET", `mysub:iss:${id}`, JSON.stringify(item)],
    ["ZADD", "mysub:iss:index", now, id],
    ["HINCRBY", "mysub:iss:stats", "total", 1],
    ["HINCRBY", "mysub:iss:stats", "active", 1],
  ], fetchImpl);
  return out ? id : null;
}

/** Service toggles + ban check before generation.
 * Returns {ok} | {ok:false, reason:"off"|"banned"|"unavailable"}.
 * Registry unconfigured => allowed (legacy behaviour). Configured but
 * unreachable => fail closed, matching ratelimit policy. */
export async function generationGate(env, service, userId, fetchImpl = fetch) {
  if (!registryConfigured(env)) return { ok: true, durable: false };
  const out = await redis(env, [
    ["GET", "mysub:svc:global"], ["GET", `mysub:svc:${service}`],
    ["GET", "mysub:svc:freeport"],
    ["SISMEMBER", "mysub:banned", userHash(userId, env)],
  ], fetchImpl);
  if (!out) return { ok: false, reason: "unavailable" };
  if (Number(out[3]) === 1) return { ok: false, reason: "banned" };
  if (out[0] === "off" || out[1] === "off") return { ok: false, reason: "off" };
  return { ok: true, durable: true, freeport: out[2] !== "off" };
}

export async function adminStats(env, fetchImpl = fetch, now = Date.now()) {
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const out = await redis(env, [
    ["HGETALL", "mysub:iss:stats"],
    ["ZCOUNT", "mysub:iss:index", dayStart, "+inf"],
    ["GET", "mysub:svc:global"], ["GET", "mysub:svc:cfwg"],
    ["GET", "mysub:svc:mywg"], ["GET", "mysub:svc:freeport"],
    ["GET", `mysub:reg:hour:${Math.floor(now / 3_600_000)}`],
    ["SCARD", "mysub:banned"],
  ], fetchImpl);
  if (!out) return null;
  const flat = out[0] || []; const stats = {};
  for (let i = 0; i < flat.length; i += 2) stats[flat[i]] = Number(flat[i + 1]) || 0;
  const svc = (v) => (v === "off" ? "off" : "on");
  return { total: stats.total || 0, active: stats.active || 0,
    terminated: stats.terminated || 0, today: Number(out[1]) || 0,
    services: { global: svc(out[2]), cfwg: svc(out[3]), mywg: svc(out[4]), freeport: svc(out[5]) },
    regsThisHour: Number(out[6]) || 0, banned: Number(out[7]) || 0 };
}

export async function listRecent(env, fetchImpl = fetch, limit = 10) {
  const ids = await redis(env, [["ZREVRANGE", "mysub:iss:index", 0, limit - 1]], fetchImpl);
  if (!ids?.[0]?.length) return ids ? [] : null;
  const rows = await redis(env, ids[0].map((id) => ["GET", `mysub:iss:${id}`]), fetchImpl);
  if (!rows) return null;
  const items = rows.map((r) => { try { return JSON.parse(r); } catch { return null; } }).filter(Boolean);
  // Annotate ban state so the panel can offer Ban vs Unban per row.
  const bans = await redis(env, items.map((i) => ["SISMEMBER", "mysub:banned", i.user]), fetchImpl);
  if (bans) items.forEach((i, n) => { i.banned = Number(bans[n]) === 1; });
  return items;
}

/** One issuance by ID (+ ban state), or null if missing/unavailable. */
export async function getIssuance(env, id, fetchImpl = fetch) {
  if (!/^[0-9a-f]{8}$/.test(String(id || ""))) return null;
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got?.[0]) return null;
  let item; try { item = JSON.parse(got[0]); } catch { return null; }
  const ban = await redis(env, [["SISMEMBER", "mysub:banned", item.user]], fetchImpl);
  item.banned = ban ? Number(ban[0]) === 1 : false;
  return item;
}

/** Ban/unban one user (by stored hash) without touching issuance status. */
export async function setUserBan(env, userHashValue, banned, fetchImpl = fetch) {
  if (!/^[0-9a-f]{16}$/.test(String(userHashValue || ""))) return false;
  const out = await redis(env,
    [[banned ? "SADD" : "SREM", "mysub:banned", userHashValue]], fetchImpl);
  return out !== null;
}

/** Terminate one issuance: status->terminated + ban its user from
 * reissue. Does NOT kill the delivered conf (see header). */
export async function terminateIssuance(env, id, fetchImpl = fetch) {
  if (!/^[0-9a-f]{8}$/.test(String(id || ""))) return { ok: false, reason: "bad-id" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  if (item.status === "terminated") return { ok: true, already: true, item };
  item.status = "terminated";
  const out = await redis(env, [
    ["SET", `mysub:iss:${id}`, JSON.stringify(item)],
    ["HINCRBY", "mysub:iss:stats", "active", -1],
    ["HINCRBY", "mysub:iss:stats", "terminated", 1],
    ["SADD", "mysub:banned", item.user],
  ], fetchImpl);
  return out ? { ok: true, item } : { ok: false, reason: "unavailable" };
}

export async function terminateAll(env, fetchImpl = fetch) {
  const ids = await redis(env, [["ZRANGE", "mysub:iss:index", 0, -1]], fetchImpl);
  if (!ids) return { ok: false, reason: "unavailable" };
  let n = 0;
  for (const id of ids[0] || []) {
    const r = await terminateIssuance(env, id, fetchImpl);
    if (r.ok && !r.already) n++;
  }
  return { ok: true, terminated: n };
}

export async function setService(env, service, on, fetchImpl = fetch) {
  if (!SERVICES.includes(service)) return false;
  const out = await redis(env, [["SET", `mysub:svc:${service}`, on ? "on" : "off"]], fetchImpl);
  return out !== null;
}

export async function resetLimits(env, fetchImpl = fetch, now = Date.now()) {
  const keys = await redis(env, [["KEYS", "mysub:reg:*"]], fetchImpl);
  if (!keys) return false;
  const list = keys[0] || [];
  if (list.length) await redis(env, list.map((k) => ["DEL", k]), fetchImpl);
  return true;
}

export async function unbanAll(env, fetchImpl = fetch) {
  const out = await redis(env, [["DEL", "mysub:banned"]], fetchImpl);
  return out !== null;
}
