// Admin panel + issuance registry (Upstash Redis REST, same env as
// ratelimit.js). SECURITY: private keys are never stored plaintext.
// Re-copy blocks (Thio 2026-12-30) are retained ONLY as AES-256-GCM
// ciphertext (item.copy, same key as below), never logged, decrypted
// only for the admin 📋 Re-copy button; removed on terminate /
// expire / delete / ban. Without the key nothing is stored. For REAL
// expiry/terminate (Thio's choice 2026-12-30) the Cloudflare account
// id + access token are retained ONLY as AES-256-GCM ciphertext
// (REGISTRY_ENCRYPTION_KEY, 32-byte base64, Vercel env only — never
// in Redis, never logged, decrypted only to DELETE the device).
// Without that key, expiry is inactive and terminate is soft-only
// (registry revoke + reissue ban), labelled as such in the panel.
import { createHmac, createHash, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { validHostPort, strictPort } from "./hostport.js";
export { validHostPort } from "./hostport.js";

export const SERVICES = ["global", "mywg"]; // MASQUE only; old WG keys stay in registry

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
  const salt = env?.USER_HASH_SECRET || env?.WEBHOOK_SECRET || env?.BOT_TOKEN || "mysub";
  return createHmac("sha256", String(salt)).update(String(userId ?? "unknown"))
    .digest("hex").slice(0, 16);
}


/** Unique issuance names, e.g. MYWG01AA / CFWG01AB (Thio 2026-12-30).
 * <TYPE><seq, min 2 digits, grows past 99><2 random uppercase letters>.
 * Seq is per prefix (MYWG conf + MYWG Hiddify share the MYWG counter,
 * so every conf/key name is unique). Name claimed with SET NX before
 * the config is sent, so caption/conf/tag can carry it. */
export function issuanceNamePrefix(type) {
  const t = String(type || "");
  return t==="combined" ? "SUB" : t.startsWith("fpwg") ? "FPWG" : t.startsWith("mywg") ? "MYWG" : "CFWG";
}
export function formatIssuanceName(prefix, seq, letters) {
  return `${prefix}${String(seq).padStart(2, "0")}${letters}`;
}
export const ISSUANCE_NAME_RE = /^(?:SUB|MYWG|CFWG|FPWG)\d{2,}[A-Z]{2}$/;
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
/** Display label, sanitised at the source (P1f): only a well-formed
 * issuance name or 8-hex ID is ever returned, so a tampered registry
 * record cannot inject HTML into Telegram messages or buttons. */
export const issuanceLabel = (item) =>
  ISSUANCE_NAME_RE.test(String(item?.name || "")) ? item.name
  : /^[0-9a-f]{8}$/.test(String(item?.id || "")) ? item.id : "?";

/** Record one issuance. Returns short ID or null (registry off/down). */
/** Validate copyable blocks for re-copy storage: 1-2 blocks, each
 * {kind:"wg"|"masque", content<=3500 chars}. Null if invalid. */
export function validCopyBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > 2) return null;
  const out = [];
  for (const b of blocks) {
    if (!b || !["wg", "masque"].includes(b.kind) ||
        typeof b.content !== "string" || !b.content ||
        b.content.length > 3500) return null;
    out.push({ kind: b.kind, content: b.content });
  }
  return out;
}
const encryptCopyBlocks = (env, blocks) => {
  const valid = validCopyBlocks(blocks);
  return valid ? encryptSecret(env, JSON.stringify(valid)) : null;
};
/** Replace/remove the encrypted re-copy blocks on one record.
 * Used after FPWG pair recording (both records carry both blocks)
 * and if the delivered paste was rebuilt with the recorded name. */
export async function attachCopyBlocks(env, ref, blocks, fetchImpl = fetch) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return false;
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got?.[0]) return false;
  let item; try { item = JSON.parse(got[0]); } catch { return false; }
  const enc = encryptCopyBlocks(env, blocks);
  if (enc) item.copy = enc; else delete item.copy;
  const out = await redis(env, [["SET", `mysub:iss:${id}`, JSON.stringify(item)]], fetchImpl);
  return out !== null;
}
/** Decrypt re-copy blocks for one active issuance.
 * {ok, item, blocks} | {ok:false, reason:"unavailable"|"not-active"|
 * "decrypt-failed"|"not-found"|"unavailable-registry"}.
 * Old keys (pre-feature) have no item.copy => unavailable. */
export async function getCopyBlocks(env, ref, fetchImpl = fetch) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, reason: "not-found" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable-registry" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  if (item.status !== "active") return { ok: false, reason: "not-active", item };
  if (!item.copy) return { ok: false, reason: "unavailable", item };
  let blocks = null;
  try { blocks = JSON.parse(decryptSecret(env, item.copy) || "null"); } catch { blocks = null; }
  blocks = validCopyBlocks(blocks);
  return blocks ? { ok: true, item, blocks }
    : { ok: false, reason: "decrypt-failed", item };
}


// --- Personal subscription link (Thio 2026-12-31) ---
// Generate -> 1 link /s/<token> instead of key blocks. Token is
// 32 random bytes; only its SHA-256 hash is the Redis key, blocks
// AES-256-GCM ciphertext, token itself retained only encrypted on
// each issuance (item.subEnc) so re-copy can re-send the link.
// Fetch re-checks every linked issuance: missing / not active /
// past expiry / banned user => link deleted + 410. Terminate /
// delete / ban / expire also delete the sub record directly.
// No registry (dev/tests): in-memory fallback, same token shape.
export const SUB_BASE = "https://mysub-bot.vercel.app/s/";
const subMemory = new Map();
export const subTokenHash = (token) =>
  createHash("sha256").update(String(token)).digest("hex");
export async function createSubscription(env, { ids, name, type, blocks },
    fetchImpl = fetch, now = Date.now()) {
  const valid = validCopyBlocks(blocks);
  if (!valid) return null;
  const token = randomBytes(32).toString("base64url");
  const hash = subTokenHash(token);
  const rec = { ids: (ids || []).filter((i) => /^[0-9a-f]{8}$/.test(i)),
    name: /^(?:SUB|MYWG|CFWG|FPWG)\d{2,}[A-Z]{2}(?:\+(?:MYWG|FPWG)\d{2,}[A-Z]{2})?$/.test(String(name || "")) ? name : null,
    type: String(type || ""), ts: now };
  if (registryConfigured(env)) {
    const enc = encryptSecret(env, JSON.stringify(valid));
    if (!enc) return null; // never store blocks plaintext
    rec.blocksEnc = enc;
    const out = await redis(env,
      [["SET", `mysub:sub:${hash}`, JSON.stringify(rec)]], fetchImpl);
    if (!out) return null;
    // Attach hash + encrypted token to each issuance for re-copy/revoke.
    for (const id of rec.ids) {
      const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
      if (!got?.[0]) continue;
      let item; try { item = JSON.parse(got[0]); } catch { continue; }
      item.subHash = hash;
      item.subEnc = encryptSecret(env, token);
      await redis(env, [["SET", `mysub:iss:${id}`, JSON.stringify(item)]], fetchImpl);
    }
  } else {
    rec.blocks = valid;
    subMemory.set(hash, rec);
  }
  return { token, url: SUB_BASE + token, hash };
}
export async function revokeSubscription(env, hash, fetchImpl = fetch) {
  if (!/^[0-9a-f]{64}$/.test(String(hash || ""))) return false;
  subMemory.set(hash, { revoked: true }); // tombstone -> 410, not 404
  if (!registryConfigured(env)) return true;
  const out = await redis(env,
    [["SET", `mysub:sub:${hash}`, JSON.stringify({ revoked: true })]], fetchImpl);
  return out !== null;
}
/** Resolve token -> {ok, blocks, name, type, expires_at} |
 * {ok:false, status:404|410}. Format selection is caller's. */
export async function getSubscription(env, token, fetchImpl = fetch, now = Date.now()) {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(String(token || "")))
    return { ok: false, status: 404 };
  const hash = subTokenHash(token);
  let rec = subMemory.get(hash) || null;
  if (!rec && registryConfigured(env)) {
    const got = await redis(env, [["GET", `mysub:sub:${hash}`]], fetchImpl);
    if (!got) return { ok: false, status: 404 };
    if (!got[0]) return { ok: false, status: 404 };
    try { rec = JSON.parse(got[0]); } catch { return { ok: false, status: 404 }; }
  }
  if (!rec) return { ok: false, status: 404 };
  if (rec.revoked) return { ok: false, status: 410 };
  let blocks = rec.blocks || null;
  if (!blocks && rec.blocksEnc) {
    try { blocks = JSON.parse(decryptSecret(env, rec.blocksEnc) || "null"); }
    catch { blocks = null; }
    blocks = validCopyBlocks(blocks);
  }
  if (!blocks) return { ok: false, status: 410 };
  // Revocation check against live issuance records.
  let expires_at = null;
  if (registryConfigured(env) && rec.ids?.length) {
    for (const id of rec.ids) {
      const state = await getIssuanceState(env, id, fetchImpl);
      if (state.status === "unavailable")
        return { ok: false, status: 503 };
      const item = state.item;
      if (state.status === "missing" || !item || item.status !== "active" || item.banned ||
          (typeof item.expires_at === "number" && item.expires_at <= now)) {
        await revokeSubscription(env, hash, fetchImpl);
        return { ok: false, status: 410 };
      }
      if (typeof item.expires_at === "number")
        expires_at = expires_at === null ? item.expires_at
          : Math.min(expires_at, item.expires_at);
    }
  }
  return { ok: true, blocks, name: rec.name, type: rec.type, expires_at };
}
/** Re-copy = subscription link. Existing link re-sent; old keys
 * with stored blocks get a link created on first re-copy. */
export async function getSubscriptionLink(env, ref, fetchImpl = fetch) {
  const r = await getCopyBlocks(env, ref, fetchImpl);
  if (!r.ok) return r;
  const item = r.item;
  if (item.subEnc) {
    const token = decryptSecret(env, item.subEnc);
    if (token && /^[A-Za-z0-9_-]{40,64}$/.test(token)) {
      // Verify still live (not revoked out from under the record).
      const live = await getSubscription(env, token, fetchImpl);
      if (live.ok) return { ok: true, item, url: SUB_BASE + token, blocks: r.blocks };
    }
  }
  const created = await createSubscription(env,
    { ids: [item.id], name: issuanceLabel(item), type: item.type, blocks: r.blocks },
    fetchImpl);
  return created ? { ok: true, item, url: created.url, blocks: r.blocks }
    : { ok: false, reason: "unavailable", item };
}

/** Persist re-configured blocks (device probe again, Thio
 * 2027-01-02): same issuance, same subscription token/link — the
 * stored copy blocks and the /s/<token> record are replaced with
 * new-endpoint blocks, endpoint label updated. Active keys only. */
export async function updateSubscriptionBlocks(env, ref, blocks, endpoint,
    fetchImpl = fetch) {
  const valid = validCopyBlocks(blocks);
  if (!valid) return { ok: false, reason: "bad-blocks" };
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, reason: "not-found" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  if (item.status !== "active") return { ok: false, reason: "not-active", item };
  const enc = encryptCopyBlocks(env, valid);
  if (!enc) return { ok: false, reason: "unavailable", item };
  // Update the live /s/<token> record first (same token/link).
  if (item.subHash) {
    const subGot = await redis(env, [["GET", `mysub:sub:${item.subHash}`]], fetchImpl);
    let rec = null;
    try { rec = subGot?.[0] ? JSON.parse(subGot[0]) : null; } catch { rec = null; }
    if (!rec || rec.revoked) return { ok: false, reason: "not-active", item };
    rec.blocksEnc = enc; delete rec.blocks; rec.updated = Date.now();
    const out = await redis(env,
      [["SET", `mysub:sub:${item.subHash}`, JSON.stringify(rec)]], fetchImpl);
    if (!out) return { ok: false, reason: "unavailable", item };
  }
  item.copy = enc;
  if (endpoint) item.endpoint = String(endpoint).slice(0, 80);
  const out = await redis(env,
    [["SET", `mysub:iss:${id}`, JSON.stringify(item)]], fetchImpl);
  return out ? { ok: true, item } : { ok: false, reason: "unavailable", item };
}

export async function recordIssuance(env, { type, userId, endpoint, account, accounts, name, copyBlocks },
    fetchImpl = fetch, now = Date.now()) {
  if (!registryConfigured(env)) return null;
  const id = randomBytes(4).toString("hex");
  const validName = ISSUANCE_NAME_RE.test(String(name || "")) ? name
    : await allocateIssuanceName(env, type, fetchImpl);
  const item = { id, name: validName, type, ts: now, user: userHash(userId, env),
    endpoint: String(endpoint || "").slice(0, 80), status: "active", expires_at: null };
  // Retain CF credentials encrypted only; expiry only when enforceable.
  const accts = (accounts?.length ? accounts : [account]).filter(a=>a?.id&&a?.token);
  if (accts.length) {
    const enc = encryptSecret(env, JSON.stringify(accts.length===1?accts[0]:accts));
    if (enc) {
      item.enc = enc;
      const { days, enforceable } = await getExpiryConfig(env, fetchImpl);
      if (enforceable) item.expires_at = now + days * 86_400_000;
    }
  }
  const copyEnc = encryptCopyBlocks(env, copyBlocks);
  if (copyEnc) item.copy = copyEnc; // ciphertext only; absent w/o key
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
    ["SISMEMBER", "mysub:banned", userHash(userId, env)],
  ], fetchImpl);
  if (!out) return { ok: false, reason: "unavailable" };
  if (Number(out[2]) === 1) return { ok: false, reason: "banned" };
  if (out[0] === "off" || out[1] === "off") return { ok: false, reason: "off" };
  return { ok: true, durable: true };
}

export async function adminStats(env, fetchImpl = fetch, now = Date.now()) {
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const out = await redis(env, [
    ["HGETALL", "mysub:iss:stats"],
    ["ZCOUNT", "mysub:iss:index", dayStart, "+inf"],
    ["GET", "mysub:svc:global"], ["GET", "mysub:svc:mywg"],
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
    services: { global: svc(out[2]), mywg: svc(out[3]) },
    regsThisHour: Number(out[4]) || 0, banned: Number(out[5]) || 0,
    expired: stats.expired || 0, expiringSoon: Number(out[6]) || 0,
    expiryDays: out[7] != null && Number.isInteger(Number(out[7]))
      ? Number(out[7]) : DEFAULT_EXPIRY_DAYS,
    encryptionConfigured: encryptionConfigured(env),
    nameSeq: { CFWG: Number(out[8]) || 0, MYWG: Number(out[9]) || 0 } };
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

/** A user's OWN issuances only (non-admin My Keys), newest first.
 * Null if registry unavailable. */
export async function listUserIssuances(env, userId, fetchImpl = fetch, limit = 10, offset = 0) {
  const items = await allIssuances(env, fetchImpl);
  if (!items) return null;
  const h = userHash(userId, env);
  return items.filter((i) => i.user === h)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(offset, offset + limit);
}

/** Owner kind of a registry record: "admin" if its stored user hash
 * matches any ADMIN_IDS entry, else "user" (non-admin). Records only
 * store the hash, so classification is hash comparison — no raw IDs. */
export function issuanceOwnerKind(item, env) {
  const admins = new Set([...parseAdminIds(env)].map((id) => userHash(id, env)));
  return admins.has(item?.user) ? "admin" : "user";
}

/** Admin Keys / Non-admin Keys split (Thio 2026-12-31): counts for
 * both sections + one page of the requested section, newest first.
 * Null if registry unavailable. */
export async function listIssuancesByOwner(env, owner, fetchImpl = fetch,
    limit = 5, offset = 0) {
  const items = await allIssuances(env, fetchImpl);
  if (!items) return null;
  const counts = { admin: { total: 0, active: 0 }, user: { total: 0, active: 0 } };
  for (const item of items) {
    const kind = issuanceOwnerKind(item, env);
    counts[kind].total++;
    if (item.status === "active") counts[kind].active++;
  }
  const rows = items.filter((i) => issuanceOwnerKind(i, env) === owner)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(offset, offset + limit);
  for (const item of rows) { // backfill names like listRecent
    if (item.name) continue;
    const name = await allocateIssuanceName(env, item.type, fetchImpl);
    if (!name) break;
    item.name = name;
    await redis(env, [["SET", `mysub:iss:${item.id}`, JSON.stringify(item)],
      ["SET", `mysub:iss:name:${name}`, item.id]], fetchImpl);
  }
  const bans = await redis(env, rows.map((i) => ["SISMEMBER", "mysub:banned", i.user]), fetchImpl);
  if (bans) rows.forEach((i, n) => { i.banned = Number(bans[n]) === 1; });
  return { rows, counts, total: counts[owner]?.total ?? 0 };
}

/** One issuance lookup distinguishing missing from Redis failure so
 * callers can fail closed without revoking valid links on blips. */
async function getIssuanceState(env, ref, fetchImpl = fetch) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { status: "missing", item: null };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { status: "unavailable", item: null };
  if (!got[0]) return { status: "missing", item: null };
  let item; try { item = JSON.parse(got[0]); } catch { return { status: "missing", item: null }; }
  const ban = await redis(env, [["SISMEMBER", "mysub:banned", item.user]], fetchImpl);
  if (!ban) return { status: "unavailable", item: null };
  item.banned = Number(ban[0]) === 1;
  return { status: "ok", item };
}

/** One issuance by ID (+ ban state), or null if missing/unavailable. */
export async function getIssuance(env, ref, fetchImpl = fetch) {
  const r = await getIssuanceState(env, ref, fetchImpl);
  return r.status === "ok" ? r.item : null;
}

/** Ban/unban one user (by stored hash) without touching issuance status. */
/** Strip encrypted re-copy blocks from every record of one user
 * (ban cleanup). Best effort; returns count stripped. */
export async function stripCopyForUser(env, userHashValue, fetchImpl = fetch) {
  try {
    const items = await allIssuances(env, fetchImpl);
    if (!items) return 0;
    let n = 0;
    for (const item of items) {
      if (item.user !== userHashValue || (!item.copy && !item.subHash)) continue;
      if (item.subHash) await revokeSubscription(env, item.subHash, fetchImpl);
      delete item.copy; delete item.subHash; delete item.subEnc;
      const out = await redis(env,
        [["SET", `mysub:iss:${item.id}`, JSON.stringify(item)]], fetchImpl);
      if (out) n++;
    }
    return n;
  } catch { return 0; }
}
export async function setUserBan(env, userHashValue, banned, fetchImpl = fetch) {
  if (!/^[0-9a-f]{16}$/.test(String(userHashValue || ""))) return false;
  const out = await redis(env,
    [[banned ? "SADD" : "SREM", "mysub:banned", userHashValue]], fetchImpl);
  if (out && banned) await stripCopyForUser(env, userHashValue, fetchImpl);
  return out !== null;
}

/** Decrypt retained CF credentials. Returns the account, or null if
 * ciphertext is present but unusable (key unset/rotated, corrupted,
 * or malformed plaintext). Callers must ABORT on null when item.enc
 * exists — proceeding would wipe the only copy of the credentials
 * and orphan a live device that can never be deleted (P1a). */
function retainedAccounts(env, item) {
  const plain = decryptSecret(env, item.enc);
  let parsed = null;
  try { parsed = plain ? JSON.parse(plain) : null; } catch { parsed = null; }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.length && list.every(a=>a?.id&&a?.token) ? list : null;
}

/** Terminate/expire one issuance. With retained encrypted credentials
 * the Cloudflare device is really DELETED; without them (old issuance
 * or key unset) it is soft-only. Manual terminate bans reissue; expiry
 * does not. CF-delete failure leaves it active for retry. */
export async function terminateIssuance(env, ref, fetchImpl = fetch,
    { reason = "terminated", onlyExpiredAt = null } = {}) {
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, reason: "bad-id" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) return { ok: false, reason: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
  if (item.status !== "active") {
    // Self-heal stale expiry-queue entry + any stale re-copy blocks.
    const cmds = [["ZREM", "mysub:iss:expiry", id]];
    if (item.subHash) await revokeSubscription(env, item.subHash, fetchImpl);
    if (item.copy || item.subHash) { delete item.copy; delete item.subHash; delete item.subEnc; cmds.push(["SET", `mysub:iss:${id}`, JSON.stringify(item)]); }
    await redis(env, cmds, fetchImpl);
    return { ok: true, already: true, item, deviceDeleted: false };
  }
  // Sweep guard (P1d): re-check the record itself, never trust the
  // queue score — an extended/unlimited key must not be killed.
  if (onlyExpiredAt !== null &&
      !(typeof item.expires_at === "number" && item.expires_at <= onlyExpiredAt)) {
    return { ok: false, reason: "not-expired", item };
  }
  let deviceDeleted = false, softOnly = !item.enc;
  if (item.enc) {
    const accounts = retainedAccounts(env, item);
    if (!accounts) return { ok: false, reason: "decrypt-failed", item };
    for (const account of accounts)
      if (!await deleteCloudflareDevice(account, fetchImpl))
        return { ok: false, reason: "cf-delete-failed", item };
    deviceDeleted = true;
  }
  item.status = reason === "expired" ? "expired" : "terminated";
  delete item.enc; // wipe ciphertext once device gone / soft-terminated
  delete item.copy; // re-copy blocks die with the key
  if (item.subHash) await revokeSubscription(env, item.subHash, fetchImpl);
  delete item.subHash; delete item.subEnc; // subscription link revoked
  const cmds = [
    ["SET", `mysub:iss:${id}`, JSON.stringify(item)],
    ["ZREM", "mysub:iss:expiry", id],
    ["HINCRBY", "mysub:iss:stats", "active", -1],
    ["HINCRBY", "mysub:iss:stats", item.status, 1],
  ];
  if (reason !== "expired") cmds.push(["SADD", "mysub:banned", item.user]);
  const out = await redis(env, cmds, fetchImpl);
  if (out && reason !== "expired") // ban: strip user's other copies too
    await stripCopyForUser(env, item.user, fetchImpl);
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
    const accounts = retainedAccounts(env, item);
    if (!accounts) return { ok: false, reason: "decrypt-failed", item };
    for (const account of accounts)
      if (!await deleteCloudflareDevice(account, fetchImpl))
        return { ok: false, reason: "cf-delete-failed", item };
    deviceDeleted = true;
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
  if (item.subHash) await revokeSubscription(env, item.subHash, fetchImpl);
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
  let n = 0, devices = 0, failed = 0;
  for (const id of ids[0] || []) {
    const r = await terminateIssuance(env, id, fetchImpl);
    if (r.ok && !r.already) { n++; if (r.deviceDeleted) devices++; }
    else if (!r.ok) failed++; // e.g. decrypt-failed: kept, retryable
  }
  return { ok: true, terminated: n, devicesDeleted: devices, failed };
}

/** Delete devices whose expiry passed. The queue is only a hint:
 * every entry is re-checked against its record (status active AND
 * expires_at <= now) before terminating, so extended keys are never
 * killed by a stale score (P1d). Stale entries are cleaned up
 * (missing/dead/unlimited: ZREM; extended: re-queued at the correct
 * future score, so expiry still fires later) and never count toward
 * the termination limit, so they cannot starve real expiries.
 * Undecryptable records are skipped and kept queued for a retry
 * after the encryption key is restored (P1a); scanning continues
 * past them. `limit` bounds actual termination attempts. */
export async function sweepExpired(env, fetchImpl = fetch, now = Date.now(), limit = 50) {
  const empty = { checked: 0, expired: 0, failed: 0, stale: 0, skipped: 0 };
  if (!registryConfigured(env)) return { ...empty };
  // Scan well past `limit` so stale/undecryptable head entries do
  // not block due entries behind them.
  const scan = Math.max(limit, limit * 10);
  const out = await redis(env,
    [["ZRANGEBYSCORE", "mysub:iss:expiry", "-inf", now, "LIMIT", 0, scan]], fetchImpl);
  if (!out) return { ...empty, unavailable: true };
  let checked = 0, expired = 0, failed = 0, stale = 0, skipped = 0, attempts = 0;
  const cleanStale = async (id, item) => {
    stale++;
    // Extended key: keep it queued at its real expiry, not deleted.
    if (item?.status === "active" && typeof item.expires_at === "number" &&
        item.expires_at > now) {
      await redis(env, [["ZADD", "mysub:iss:expiry", item.expires_at, id]], fetchImpl);
    } else {
      await redis(env, [["ZREM", "mysub:iss:expiry", id]], fetchImpl);
    }
  };
  for (const id of out[0] || []) {
    if (attempts >= limit) break;
    checked++;
    const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
    if (!got) { failed++; break; } // registry down: stop, retry next sweep
    let item = null;
    try { item = got[0] ? JSON.parse(got[0]) : null; } catch { item = null; }
    if (!item || item.status !== "active" ||
        !(typeof item.expires_at === "number" && item.expires_at <= now)) {
      await cleanStale(id, item);
      continue;
    }
    attempts++;
    const r = await terminateIssuance(env, id, fetchImpl,
      { reason: "expired", onlyExpiredAt: now });
    if (r.ok && !r.already) expired++;
    else if (r.ok && r.already) await cleanStale(id, r.item);
    else if (r.reason === "decrypt-failed") skipped++; // kept queued
    else if (r.reason === "not-expired") await cleanStale(id, r.item);
    else failed++;
  }
  return { checked, expired, failed, stale, skipped };
}

// --- Cron/sweep failure alert (Thio approved 2026-12-30) ---
// Telegram to ADMIN_IDS only, deduped/throttled 24h per reason via
// Redis SET NX EX (in-memory fallback when Redis itself is down, so
// a Redis outage still alerts once per instance). No secrets, no
// key material in the text. Never throws.
const alertMemory = new Map();
export function sweepFailure(result) {
  if (!result) return "sweep returned no result";
  if (result.unavailable) return "registry unavailable";
  if (result.failed > 0) return `${result.failed} termination(s) failed`;
  if (result.skipped > 0) return `${result.skipped} undecryptable record(s) skipped`;
  return null;
}
export async function alertAdmins(env, reason, detail = "", fetchImpl = fetch, now = Date.now()) {
  try {
    const admins = [...parseAdminIds(env)];
    if (!env?.BOT_TOKEN || !admins.length) return { sent: 0, deduped: false };
    const key = `mysub:alert:${String(reason).replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}`;
    let claimed = null;
    if (registryConfigured(env)) {
      const out = await redis(env, [["SET", key, String(now), "NX", "EX", 86400]], fetchImpl);
      if (out) claimed = out[0] === "OK";
    }
    if (claimed === null) { // Redis down/unconfigured: memory throttle
      if (alertMemory.has(key) && now - alertMemory.get(key) < 86_400_000) return { sent: 0, deduped: true };
      alertMemory.set(key, now); claimed = true;
    }
    if (!claimed) return { sent: 0, deduped: true };
    const text = `⚠️ MySub bot expiry sweep failure\n${reason}` +
      (detail ? `\n${detail}` : "") +
      `\n${new Date(now).toISOString().slice(0, 16).replace("T", " ")}Z` +
      `\nKeys past expiry stay usable until a sweep succeeds. Check Vercel cron + Upstash.`;
    let sent = 0;
    for (const id of admins) {
      const r = await fetchImpl(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: id, text }),
        signal: AbortSignal.timeout(10000),
      }).then((x) => x.json().catch(() => null)).catch(() => null);
      if (r?.ok === true) {
        sent++;
        const alertId = r.result?.message_id;
        if (Number.isInteger(alertId)) {
          for (const get of [getTabMessage, getCopyMessage]) {
            const old = await get(env, id, fetchImpl).catch(() => null);
            if (old && old !== alertId) await fetchImpl(
              `https://api.telegram.org/bot${env.BOT_TOKEN}/deleteMessage`,
              { method: "POST", headers: { "content-type": "application/json" },
                body: JSON.stringify({ chat_id: id, message_id: old }),
                signal: AbortSignal.timeout(10000) }).catch(() => null);
          }
          await clearCopyMessage(env, id, fetchImpl).catch(() => null);
          await setTabMessage(env, id, alertId, fetchImpl).catch(() => null);
        }
      }
    }
    return { sent, deduped: false };
  } catch { return { sent: 0, deduped: false }; }
}
export async function alertSweepFailure(env, result, source, fetchImpl = fetch, now = Date.now()) {
  const reason = sweepFailure(result);
  if (!reason) return { sent: 0, deduped: false };
  const detail = result && typeof result === "object"
    ? `${source}: checked ${result.checked ?? 0}, expired ${result.expired ?? 0}, failed ${result.failed ?? 0}, skipped ${result.skipped ?? 0}` : source;
  return alertAdmins(env, reason, detail, fetchImpl, now);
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
    const r = await sweepExpired(env, fetchImpl, now);
    await alertSweepFailure(env, r, "opportunistic sweep", fetchImpl, now);
    return r;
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
  const list = (keys[0] || []).filter((k) => !String(k).endsWith(":extra")); // keep paid credits
  if (list.length) {
    const del = await redis(env, list.map((k) => ["DEL", k]), fetchImpl);
    if (!del) return false;
  }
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
 * MASQUE only (WireGuard outputs removed 2026-12-30: ISP blocks WG
 * UDP, only MASQUE connects). Applied to NEW MYWG keys only. */
export const DEFAULT_SERVER = {
  endpointMode: "fixed", // fixed | custom
  customEndpoint: "162.159.198.1:443",
  portOverride: null, scanner: true, vhttp: "auto",
};
/** Validate one editor field. Returns {ok,value} | {ok:false,error}. */
export function validateServerField(field, raw) {
  const v = String(raw ?? "").trim();
  const bad = (error) => ({ ok: false, error });
  switch (field) {
    case "endpointMode": return ["fixed","custom"].includes(v.toLowerCase())
      ? { ok: true, value: v.toLowerCase() } : bad("mode: fixed | custom");
    case "customEndpoint": { const e = validHostPort(v); return e ? { ok: true, value: e } : bad("use host:port, e.g. 162.159.198.1:443"); }
    case "portOverride": {
      if (["", "off", "none", "0"].includes(v.toLowerCase())) return { ok: true, value: null };
      const n = strictPort(v); return n
        ? { ok: true, value: n } : bad("port 1-65535, or off"); }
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
    if (f === "portOverride") val = val === "" || val == null ? null : Number(val);
    else if (f === "scanner") val = val === "true" || val === true;
    const check = validateServerField(f, f === "scanner" ? (val ? "on" : "off") : val ?? "off");
    if (check.ok) out[f] = check.value;
    // P1e: a stored-but-invalid custom endpoint / port override is
    // kept raw so generation fails loudly in the builder instead of
    // silently substituting the default endpoint.
    else if (f === "customEndpoint" || f === "portOverride") out[f] = flat[i + 1];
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
  if (!e) return { ok: false, error: "use host:port, e.g. 162.159.198.1:443" };
  const id = await resolveIssuanceId(env, ref, fetchImpl);
  if (!id) return { ok: false, error: "not-found" };
  const got = await redis(env, [["GET", `mysub:iss:${id}`]], fetchImpl);
  if (!got?.[0]) return { ok: false, error: "not-found" };
  let item; try { item = JSON.parse(got[0]); } catch { return { ok: false, error: "not-found" }; }
  item.endpoint = e;
  const out = await redis(env, [["SET", `mysub:iss:${id}`, JSON.stringify(item)]], fetchImpl);
  return out ? { ok: true, item, endpoint: e } : { ok: false, error: "unavailable" };
}

/** One-tab UI: the single interactive message per chat. Stored so
 * text commands (/start, /keys, /admin…) edit the same message
 * instead of spawning a new "tab" each time. */
export async function getTabMessage(env, chatId, fetchImpl = fetch) {
  const out = await redis(env, [["GET", `mysub:tab:${userHash(chatId, env)}`]], fetchImpl);
  const n = Number(out?.[0]);
  return Number.isInteger(n) && n > 0 ? n : null;
}
export async function setTabMessage(env, chatId, messageId, fetchImpl = fetch) {
  if (!Number.isInteger(messageId) || messageId <= 0) return false;
  const out = await redis(env,
    [["SET", `mysub:tab:${userHash(chatId, env)}`, String(messageId)]], fetchImpl);
  return out !== null;
}

/** Clean tabs: the single copy message per chat (both blocks in
 * one message). Stored so a new generation/re-copy deletes the
 * previous copy message — main tab + 1 copy message only. */
export async function getCopyMessage(env, chatId, fetchImpl = fetch) {
  const out = await redis(env, [["GET", `mysub:copytab:${userHash(chatId, env)}`]], fetchImpl);
  const n = Number(out?.[0]);
  return Number.isInteger(n) && n > 0 ? n : null;
}
export async function setCopyMessage(env, chatId, messageId, fetchImpl = fetch) {
  if (!Number.isInteger(messageId) || messageId <= 0) return false;
  const out = await redis(env,
    [["SET", `mysub:copytab:${userHash(chatId, env)}`, String(messageId)]], fetchImpl);
  return out !== null;
}
export async function clearCopyMessage(env, chatId, fetchImpl = fetch) {
  const out = await redis(env,
    [["DEL", `mysub:copytab:${userHash(chatId, env)}`]], fetchImpl);
  return out !== null;
}
