// Admin panel + issuance registry (Upstash Redis REST, same env as
// ratelimit.js). SECURITY: private keys are never stored. For REAL
// expiry/terminate (Thio's choice 2026-12-30) the Cloudflare account
// id + access token are retained ONLY as AES-256-GCM ciphertext
// (REGISTRY_ENCRYPTION_KEY, 32-byte base64, Vercel env only — never
// in Redis, never logged, decrypted only to DELETE the device).
// Without that key, expiry is inactive and terminate is soft-only
// (registry revoke + reissue ban), labelled as such in the panel.
import { createHmac, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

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

function encryptionKey(env) {
  try {
    const k = Buffer.from(String(env?.REGISTRY_ENCRYPTION_KEY || ""), "base64");
    return k.length === 32 ? k : null;
  } catch { return null; }
}
export function encryptionConfigured(env) { return encryptionKey(env) !== null; }

/** AES-256-GCM encrypt a secret string. Null if key unset/invalid. */
export function encryptSecret(env, plaintext) {
  const key = encryptionKey(env);
  if (!key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"),
    ct.toString("base64url")].join(".");
}
export function decryptSecret(env, blob) {
  const key = encryptionKey(env);
  if (!key || typeof blob !== "string") return null;
  try {
    const [v, iv, tag, ct] = blob.split(".");
    if (v !== "v1") return null;
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch { return null; }
}

export const DEFAULT_EXPIRY_DAYS = 30;
/** {days, enforceable}: days 0 = never. Enforceable only with key+registry. */
export async function getExpiryConfig(env, fetchImpl = fetch) {
  let days = DEFAULT_EXPIRY_DAYS;
  if (registryConfigured(env)) {
    const out = await redis(env, [["GET", "mysub:expiry:days"]], fetchImpl);
    const n = Number(out?.[0]);
    if (out?.[0] != null && Number.isInteger(n) && n >= 0 && n <= 3650) days = n;
  }
  return { days, enforceable: days > 0 && encryptionConfigured(env) && registryConfigured(env) };
}
export async function setExpiryDays(env, days, fetchImpl = fetch) {
  if (!Number.isInteger(days) || days < 0 || days > 3650) return false;
  const out = await redis(env, [["SET", "mysub:expiry:days", String(days)]], fetchImpl);
  return out !== null;
}

/** DELETE the Cloudflare WARP device/account. 404 counts as gone. */
export async function deleteCloudflareDevice(account, fetchImpl = fetch) {
  if (!account?.id || !account?.token) return false;
  const v = /^v0a\d+$/.test(account.apiVersion || "") ? account.apiVersion : "v0a5641";
  try {
    const res = await fetchImpl(
      `https://api.cloudflareclient.com/${v}/reg/${encodeURIComponent(account.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${account.token}`,
          "User-Agent": "1.1.1.1/6.38.9-5641 (Android 16.0.0)",
          "CF-Client-Version": "a-6.38.9-5641" },
        signal: AbortSignal.timeout(10_000),
      });
    return res.ok || res.status === 404;
  } catch { return false; }
}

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


/** Unique issuance names, e.g. MYWG01AA / CFWG01AB (Thio 2026-12-30).
 * <TYPE><seq, min 2 digits, grows past 99><2 random uppercase letters>.
 * Seq is per prefix (MYWG conf + MYWG Hiddify share the MYWG counter,
 * so every conf/key name is unique). Name claimed with SET NX before
 * the config is sent, so caption/conf/tag can carry it. */
export function issuanceNamePrefix(type) {
  return String(type || "").startsWith("mywg") ? "MYWG" : "CFWG";
}
export function formatIssuanceName(prefix, seq, letters) {
  return `${prefix}${String(seq).padStart(2, "0")}${letters}`;
}
export const ISSUANCE_NAME_RE = /^(?:MYWG|CFWG)\d{2,}[A-Z]{2}$/;
const randomLetters = () => Array.from(randomBytes(2),
  (b) => String.fromCharCode(65 + (b % 26))).join("");

/** Reserve the next unique name for a type. Null if registry off/down
 * (caller falls back to generic labels; recordIssuance retries). */
export async function allocateIssuanceName(env, type, fetchImpl = fetch,
    lettersFn = randomLetters) {
  if (!registryConfigured(env)) return null;
  const prefix = issuanceNamePrefix(type);
  const seqOut = await redis(env, [["INCR", `mysub:iss:seq:${prefix}`]], fetchImpl);
  const seq = Number(seqOut?.[0]);
  if (!Number.isInteger(seq) || seq < 1) return null;
  for (let attempt = 0; attempt < 10; attempt++) {
    const name = formatIssuanceName(prefix, seq, lettersFn());
    const claimed = await redis(env,
      [["SET", `mysub:iss:name:${name}`, "pending", "NX", "EX", 3600]], fetchImpl);
    if (claimed?.[0] === "OK") return name; // collision -> retry letters
    if (!claimed) return null;
  }
  return null;
}

/** Resolve an admin reference (8-hex ID or unique name, any case)
 * to the issuance ID, or null. */
export async function resolveIssuanceId(env, ref, fetchImpl = fetch) {
  const r = String(ref || "").trim();
  if (/^[0-9a-f]{8}$/i.test(r)) return r.toLowerCase();
  const name = r.toUpperCase();
  if (!ISSUANCE_NAME_RE.test(name) || !registryConfigured(env)) return null;
  const out = await redis(env, [["GET", `mysub:iss:name:${name}`]], fetchImpl);
  const id = out?.[0];
  return /^[0-9a-f]{8}$/.test(String(id || "")) ? id : null;
}
export const issuanceLabel = (item) => item?.name || item?.id || "?";

/** Record one issuance. Returns short ID or null (registry off/down). */
export async function recordIssuance(env, { type, userId, endpoint, account, name },
    fetchImpl = fetch, now = Date.now()) {
  if (!registryConfigured(env)) return null;
  const id = randomBytes(4).toString("hex");
  const validName = ISSUANCE_NAME_RE.test(String(name || "")) ? name
    : await allocateIssuanceName(env, type, fetchImpl);
  const item = { id, name: validName, type, ts: now, user: userHash(userId, env),
    endpoint: String(endpoint || "").slice(0, 80), status: "active", expires_at: null };
  // Retain CF credentials encrypted only; expiry only when enforceable.
  if (account?.id && account?.token) {
    const enc = encryptSecret(env, JSON.stringify(account));
    if (enc) {
      item.enc = enc;
      const { days, enforceable } = await getExpiryConfig(env, fetchImpl);
      if (enforceable) item.expires_at = now + days * 86_400_000;
    }
  }
  const cmds = [
    ["SET", `mysub:iss:${id}`, JSON.stringify(item)],
    ["ZADD", "mysub:iss:index", now, id],
    ["HINCRBY", "mysub:iss:stats", "total", 1],
    ["HINCRBY", "mysub:iss:stats", "active", 1],
  ];
  if (item.expires_at) cmds.push(["ZADD", "mysub:iss:expiry", item.expires_at, id]);
  if (validName) cmds.push(["SET", `mysub:iss:name:${validName}`, id]);
  const out = await redis(env, cmds, fetchImpl);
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
    ["ZCOUNT", "mysub:iss:expiry", now, now + 7 * 86_400_000],
    ["GET", "mysub:expiry:days"],
    ["GET", "mysub:iss:seq:CFWG"], ["GET", "mysub:iss:seq:MYWG"],
  ], fetchImpl);
  if (!out) return null;
  const flat = out[0] || []; const stats = {};
  for (let i = 0; i < flat.length; i += 2) stats[flat[i]] = Number(flat[i + 1]) || 0;
  const svc = (v) => (v === "off" ? "off" : "on");
  return { total: stats.total || 0, active: stats.active || 0,
    terminated: stats.terminated || 0, today: Number(out[1]) || 0,
    services: { global: svc(out[2]), cfwg: svc(out[3]), mywg: svc(out[4]), freeport: svc(out[5]) },
    regsThisHour: Number(out[6]) || 0, banned: Number(out[7]) || 0,
    expired: stats.expired || 0, expiringSoon: Number(out[8]) || 0,
    expiryDays: out[9] != null && Number.isInteger(Number(out[9]))
      ? Number(out[9]) : DEFAULT_EXPIRY_DAYS,
    encryptionConfigured: encryptionConfigured(env),
    nameSeq: { CFWG: Number(out[10]) || 0, MYWG: Number(out[11]) || 0 } };
}

export async function listRecent(env, fetchImpl = fetch, limit = 10, offset = 0) {
  const ids = await redis(env, [["ZREVRANGE", "mysub:iss:index", offset, offset + limit - 1]], fetchImpl);
  if (!ids?.[0]?.length) return ids ? [] : null;
  const rows = await redis(env, ids[0].map((id) => ["GET", `mysub:iss:${id}`]), fetchImpl);
  if (!rows) return null;
  const items = rows.map((r) => { try { return JSON.parse(r); } catch { return null; } }).filter(Boolean);
  // Annotate ban state so the panel can offer Ban vs Unban per row.
  // Backfill unique names for pre-naming issuances (best effort).
  for (const item of items) {
    if (item.name) continue;
    const name = await allocateIssuanceName(env, item.type, fetchImpl);
    if (!name) break;
    item.name = name;
    await redis(env, [["SET", `mysub:iss:${item.id}`, JSON.stringify(item)],
      ["SET", `mysub:iss:name:${name}`, item.id]], fetchImpl);
  }
  const bans = await redis(env, items.map((i) => ["SISMEMBER", "mysub:banned", i.user]), fetchImpl);
  if (bans) items.forEach((i, n) => { i.banned = Number(bans[n]) === 1; });
  return items;
}

/** One issuance by ID (+ ban state), or null if missing/unavailable. */
export async function getIssuance(env, ref, fetchImpl = fetch) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return null;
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

/** Terminate/expire one issuance. With retained encrypted credentials
 * the Cloudflare device is really DELETED; without them (old issuance
 * or key unset) it is soft-only. Manual terminate bans reissue; expiry
 * does not. CF-delete failure leaves it active for retry. */
export async function terminateIssuance(env, ref, fetchImpl = fetch, { reason = "terminated" } = {}) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, reason: "bad-id" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  if (item.status !== "active") return { ok: true, already: true, item, deviceDeleted: false };
  let deviceDeleted = false, softOnly = !item.enc;
  if (item.enc) {
    const plain = decryptSecret(env, item.enc);
    let account = null;
    try { account = plain ? JSON.parse(plain) : null; } catch { account = null; }
    if (!account) softOnly = true; // key rotated/unset: cannot delete, soft only
    else {
      deviceDeleted = await deleteCloudflareDevice(account, fetchImpl);
      if (!deviceDeleted) return { ok: false, reason: "cf-delete-failed", item };
    }
  }
  item.status = reason === "expired" ? "expired" : "terminated";
  delete item.enc; // wipe ciphertext once device gone / soft-terminated
  const cmds = [
    ["SET", `mysub:iss:${id}`, JSON.stringify(item)],
    ["ZREM", "mysub:iss:expiry", id],
    ["HINCRBY", "mysub:iss:stats", "active", -1],
    ["HINCRBY", "mysub:iss:stats", item.status, 1],
  ];
  if (reason !== "expired") cmds.push(["SADD", "mysub:banned", item.user]);
  const out = await redis(env, cmds, fetchImpl);
  return out ? { ok: true, item, deviceDeleted, softOnly }
             : { ok: false, reason: "unavailable" };
}

/** Delete one issuance COMPLETELY (admin): delete the Cloudflare
 * device if credentials are retained (active keys), then remove the
 * registry record, name index, expiry queue entry and stats counts.
 * Irreversible; caller must confirm first. Distinct from terminate
 * (record kept + reissue ban) and expire-now (record kept, no ban):
 * delete leaves no record and does not ban. CF-delete failure keeps
 * the record so it can be retried. */
export async function deleteIssuance(env, ref, fetchImpl = fetch) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, reason: "bad-id" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  let deviceDeleted = false, softOnly = false;
  if (item.enc) {
    const plain = decryptSecret(env, item.enc);
    let account = null;
    try { account = plain ? JSON.parse(plain) : null; } catch { account = null; }
    if (!account) softOnly = true; // key rotated/unset: record still deletable
    else {
      deviceDeleted = await deleteCloudflareDevice(account, fetchImpl);
      if (!deviceDeleted) return { ok: false, reason: "cf-delete-failed", item };
    }
  } else if (item.status === "active") softOnly = true;
  const status = ["active", "terminated", "expired"].includes(item.status)
    ? item.status : "active";
  const cmds = [
    ["DEL", `mysub:iss:${id}`],
    ["ZREM", "mysub:iss:index", id],
    ["ZREM", "mysub:iss:expiry", id],
    ["HINCRBY", "mysub:iss:stats", "total", -1],
    ["HINCRBY", "mysub:iss:stats", status, -1],
  ];
  if (item.name) cmds.push(["DEL", `mysub:iss:name:${item.name}`]);
  const out = await redis(env, cmds, fetchImpl);
  return out ? { ok: true, item, deviceDeleted, softOnly }
             : { ok: false, reason: "unavailable" };
}

/** All registry records (for cleanup counting). Null if unavailable. */
async function allIssuances(env, fetchImpl) {
  const ids = await redis(env, [["ZRANGE", "mysub:iss:index", 0, -1]], fetchImpl);
  if (!ids) return null;
  if (!ids[0]?.length) return [];
  const rows = await redis(env, ids[0].map((id) => ["GET", `mysub:iss:${id}`]), fetchImpl);
  if (!rows) return null;
  return rows.map((r) => { try { return JSON.parse(r); } catch { return null; } })
    .filter(Boolean);
}

/** Count terminated/expired records awaiting cleanup, or null. */
export async function countDeadIssuances(env, fetchImpl = fetch) {
  const items = await allIssuances(env, fetchImpl);
  return items ? items.filter((i) => i.status !== "active").length : null;
}

/** Danger-zone cleanup: delete every terminated/expired record
 * completely. Active keys are never touched. */
export async function deleteDeadIssuances(env, fetchImpl = fetch) {
  const items = await allIssuances(env, fetchImpl);
  if (!items) return { ok: false, reason: "unavailable" };
  let deleted = 0, failed = 0;
  for (const item of items) {
    if (item.status === "active") continue;
    const r = await deleteIssuance(env, item.id, fetchImpl);
    if (r.ok) deleted++; else failed++;
  }
  return { ok: true, deleted, failed };
}

export async function terminateAll(env, fetchImpl = fetch) {
  const ids = await redis(env, [["ZRANGE", "mysub:iss:index", 0, -1]], fetchImpl);
  if (!ids) return { ok: false, reason: "unavailable" };
  let n = 0, devices = 0;
  for (const id of ids[0] || []) {
    const r = await terminateIssuance(env, id, fetchImpl);
    if (r.ok && !r.already) { n++; if (r.deviceDeleted) devices++; }
  }
  return { ok: true, terminated: n, devicesDeleted: devices };
}

/** Delete devices whose expiry passed. Failures stay queued for retry. */
export async function sweepExpired(env, fetchImpl = fetch, now = Date.now(), limit = 50) {
  if (!registryConfigured(env)) return { checked: 0, expired: 0, failed: 0, skipped: true };
  const out = await redis(env,
    [["ZRANGEBYSCORE", "mysub:iss:expiry", "-inf", now, "LIMIT", 0, limit]], fetchImpl);
  if (!out) return { checked: 0, expired: 0, failed: 0, unavailable: true };
  let expired = 0, failed = 0;
  for (const id of out[0] || []) {
    const r = await terminateIssuance(env, id, fetchImpl, { reason: "expired" });
    if (r.ok) expired++; else failed++;
  }
  return { checked: (out[0] || []).length, expired, failed };
}

let lastSweepAt = 0;
/** Opportunistic sweep on webhook traffic, throttled 1h per instance
 * + Redis timestamp across instances. Never throws. */
export async function maybeSweepExpired(env, fetchImpl = fetch, now = Date.now()) {
  if (now - lastSweepAt < 3_600_000 || !registryConfigured(env)) return null;
  lastSweepAt = now;
  try {
    const out = await redis(env, [["GET", "mysub:expiry:last-sweep"]], fetchImpl);
    if (out && now - Number(out[0] || 0) < 3_600_000) return null;
    await redis(env, [["SET", "mysub:expiry:last-sweep", String(now)]], fetchImpl);
    return await sweepExpired(env, fetchImpl, now);
  } catch { return null; }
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

/** Per-key limit control (admin full access). days=null => unlimited
 * (clears expires_at + expiry queue). Positive integer days sets
 * expires_at = now + days. Only active issuances can be (re)limited.
 * enforceable=false when no retained credentials/key: sweep will mark
 * it expired but cannot delete the delivered conf's device. */
export async function setIssuanceLimit(env, ref, days, fetchImpl = fetch, now = Date.now()) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, reason: "bad-id" };
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650))
    return { ok: false, reason: "bad-days" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  if (item.status !== "active") return { ok: false, reason: "not-active", item };
  item.expires_at = days === null ? null : now + days * 86_400_000;
  const cmds = [["SET", `mysub:iss:${id}`, JSON.stringify(item)]];
  cmds.push(item.expires_at
    ? ["ZADD", "mysub:iss:expiry", item.expires_at, id]
    : ["ZREM", "mysub:iss:expiry", id]);
  const out = await redis(env, cmds, fetchImpl);
  return out ? { ok: true, item, expires_at: item.expires_at,
      enforceable: Boolean(item.enc) && encryptionConfigured(env) }
    : { ok: false, reason: "unavailable" };
}

/** Extend one key by extraDays from max(now, current expiry). An
 * unlimited key becomes limited to now+extraDays. */
export async function extendIssuance(env, ref, extraDays = 30, fetchImpl = fetch, now = Date.now()) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, reason: "bad-id" };
  if (!Number.isInteger(extraDays) || extraDays < 1 || extraDays > 3650)
    return { ok: false, reason: "bad-days" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  if (item.status !== "active") return { ok: false, reason: "not-active", item };
  const base = Math.max(now, Number(item.expires_at) || 0);
  item.expires_at = base + extraDays * 86_400_000;
  const out = await redis(env, [
    ["SET", `mysub:iss:${id}`, JSON.stringify(item)],
    ["ZADD", "mysub:iss:expiry", item.expires_at, id],
  ], fetchImpl);
  return out ? { ok: true, item, expires_at: item.expires_at,
      enforceable: Boolean(item.enc) && encryptionConfigured(env) }
    : { ok: false, reason: "unavailable" };
}

/** ---- Server editor settings (admin full edit, Redis hash) ----
 * Applied to NEW CFWG/MYWG generation only; delivered confs unchanged. */
import net from "node:net";
export const DEFAULT_SERVER = {
  // Default fixed engage:2408 — the endpoint proven to connect for
  // Thio. Freeport best-edge (e.g. 162.159.192.84:1701) timed out in
  // Shadowrocket on his ISP; it stays opt-in via Server editor.
  endpointMode: "fixed", // fixed | mybest | phonebest | freeport | custom
  customEndpoint: "engage.cloudflareclient.com:2408",
  portOverride: null, dns: "1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001",
  mtu: 1280, keepalive: 25, allowedIps: "v4v6", scanner: true, vhttp: "auto",
};
const HOST_RE = /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
export function validHostPort(s) {
  const v = String(s || "").trim();
  let host, port;
  if (v.startsWith("[")) { const m = v.match(/^\[([^\]]+)\]:(\d{1,5})$/); if (!m || net.isIP(m[1]) !== 6) return null; host = `[${m[1]}]`; port = Number(m[2]); }
  else { const i = v.lastIndexOf(":"); if (i < 1) return null; host = v.slice(0, i); port = Number(v.slice(i + 1));
    if (net.isIP(host) !== 4 && !HOST_RE.test(host)) return null; }
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? `${host}:${port}` : null;
}
/** Validate one editor field. Returns {ok,value} | {ok:false,error}. */
export function validateServerField(field, raw) {
  const v = String(raw ?? "").trim();
  const bad = (error) => ({ ok: false, error });
  switch (field) {
    case "endpointMode": return ["freeport","fixed","custom","mybest","phonebest"].includes(v.toLowerCase())
      ? { ok: true, value: v.toLowerCase() } : bad("mode: fixed | mybest | phonebest | freeport | custom");
    case "customEndpoint": { const e = validHostPort(v); return e ? { ok: true, value: e } : bad("use host:port, e.g. 162.159.192.1:2408"); }
    case "portOverride": {
      if (["", "off", "none", "0"].includes(v.toLowerCase())) return { ok: true, value: null };
      const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 65535
        ? { ok: true, value: n } : bad("port 1-65535, or off"); }
    case "dns": {
      const parts = v.split(/[,\s]+/).filter(Boolean);
      return parts.length >= 1 && parts.length <= 4 &&
        parts.every((p) => net.isIP(p) || HOST_RE.test(p))
        ? { ok: true, value: parts.join(", ") } : bad("1-4 DNS IPs/hostnames, comma separated"); }
    case "mtu": { const n = Number(v); return Number.isInteger(n) && n >= 576 && n <= 1500
      ? { ok: true, value: n } : bad("MTU 576-1500"); }
    case "keepalive": { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 300
      ? { ok: true, value: n } : bad("keepalive 0-300 seconds"); }
    case "allowedIps": return ["v4", "v4v6"].includes(v.toLowerCase())
      ? { ok: true, value: v.toLowerCase() } : bad("allowedIps: v4 | v4v6");
    case "scanner": return ["on","off","true","false"].includes(v.toLowerCase())
      ? { ok: true, value: ["on","true"].includes(v.toLowerCase()) } : bad("scanner: on | off");
    case "vhttp": return ["auto","h3","h2"].includes(v.toLowerCase())
      ? { ok: true, value: v.toLowerCase() } : bad("vhttp: auto | h3 | h2");
    default: return bad("unknown field");
  }
}
export async function getServerSettings(env, fetchImpl = fetch) {
  const out = { ...DEFAULT_SERVER };
  if (!registryConfigured(env)) return out;
  const res = await redis(env, [["HGETALL", "mysub:server"]], fetchImpl);
  const flat = res?.[0] || [];
  for (let i = 0; i < flat.length; i += 2) {
    const f = flat[i]; if (!(f in DEFAULT_SERVER)) continue;
    let val = flat[i + 1];
    if (["mtu","keepalive"].includes(f)) val = Number(val);
    else if (f === "portOverride") val = val === "" || val == null ? null : Number(val);
    else if (f === "scanner") val = val === "true" || val === true;
    const check = validateServerField(f, f === "scanner" ? (val ? "on" : "off") : val ?? "off");
    if (check.ok) out[f] = check.value;
  }
  return out;
}
export async function setServerSetting(env, field, raw, fetchImpl = fetch) {
  const check = validateServerField(field, raw);
  if (!check.ok) return check;
  if (!registryConfigured(env)) return { ok: false, error: "registry unavailable" };
  const stored = check.value === null ? "" : String(check.value);
  const out = await redis(env, [["HSET", "mysub:server", field, stored]], fetchImpl);
  return out ? { ok: true, value: check.value } : { ok: false, error: "registry unavailable" };
}
export async function resetServerSettings(env, fetchImpl = fetch) {
  if (!registryConfigured(env)) return false;
  return (await redis(env, [["DEL", "mysub:server"]], fetchImpl)) !== null;
}
/** Pending text-input state for editor (Redis TTL 10m, memory fallback). */
const pendingMem = new Map();
export async function setPendingEdit(env, userId, field, fetchImpl = fetch) {
  pendingMem.set(String(userId), field);
  if (registryConfigured(env))
    await redis(env, [["SET", `mysub:pending:${userHash(userId, env)}`, field, "EX", 600]], fetchImpl);
}
export async function getPendingEdit(env, userId, fetchImpl = fetch) {
  if (registryConfigured(env)) {
    const out = await redis(env, [["GET", `mysub:pending:${userHash(userId, env)}`]], fetchImpl);
    if (out?.[0]) return out[0];
    if (out) { pendingMem.delete(String(userId)); return null; }
  }
  return pendingMem.get(String(userId)) || null;
}
export async function clearPendingEdit(env, userId, fetchImpl = fetch) {
  pendingMem.delete(String(userId));
  if (registryConfigured(env))
    await redis(env, [["DEL", `mysub:pending:${userHash(userId, env)}`]], fetchImpl);
}
/** Per-key endpoint edit: registry field only — delivered conf unchanged. */
export async function setIssuanceEndpoint(env, ref, endpoint, fetchImpl = fetch) {
  const e = validHostPort(endpoint);
  if (!e) return { ok: false, error: "use host:port, e.g. 162.159.192.1:2408" };
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, error: "not-found" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got?.[0]) return { ok: false, error: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, error: "not-found" }; }
  item.endpoint = e;
  const out = await redis(env, [["SET", `mysub:iss:${id}`, JSON.stringify(item)]], fetchImpl);
  return out ? { ok: true, item, endpoint: e } : { ok: false, error: "unavailable" };
}
