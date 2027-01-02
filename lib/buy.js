// Buy More + extra-key requests (Thio 2027-01-01): non-admins buy via
// Telegram contact; request in app, admin approve (+1 generation
// credit) / decline per request, user notified. User id stored only
// AES-256-GCM encrypted (for notify); hash used for credit/dedupe.
import { randomBytes } from "node:crypto";
import { redis, userHash, encryptSecret, decryptSecret } from "./admin.js";
import { grantExtraCredit } from "./ratelimit.js";

export const BUY_MORE_URL = "https://t.me/user_8372602610";
const cleanName = (s) => String(s || "").replace(/[^\p{L}\p{N} _.-]/gu, "").slice(0, 40);
const pub = (r) => r && ({ id: r.id, name: r.name || "user",
  username: r.username || null, ts: r.ts, status: r.status });

export async function createKeyRequest(env, user, fetchImpl = fetch, now = Date.now(), _depth = 0) {
  const h = userHash(user.id, env);
  const pendKey = `mysub:req:pending:${h}`;
  const existing = await redis(env, [["GET", pendKey]], fetchImpl);
  if (!existing) return { ok: false, reason: "unavailable" };
  if (existing[0]) {
    const got = await redis(env, [["GET", `mysub:req:${existing[0]}`]], fetchImpl);
    if (got?.[0]) { try { return { ok: true, duplicate: true, request: pub(JSON.parse(got[0])) }; } catch {} }
  }
  const id = randomBytes(4).toString("hex");
  const rec = { id, user: h, enc: encryptSecret(env, String(user.id)),
    name: cleanName(user.first_name) || "user",
    username: /^[A-Za-z0-9_]{3,32}$/.test(user.username || "") ? user.username : null,
    ts: now, status: "pending" };
  const claimed = await redis(env,
    [["SET", pendKey, id, "NX", "EX", 7 * 86400]], fetchImpl);
  if (!claimed) return { ok: false, reason: "unavailable" };
  if (claimed[0] !== "OK") {
    if (_depth >= 2) return { ok: false, reason: "unavailable" };
    return createKeyRequest(env, user, fetchImpl, now, _depth + 1);
  }
  const out = await redis(env, [
    ["SET", `mysub:req:${id}`, JSON.stringify(rec)],
    ["ZADD", "mysub:req:index", now, id],
  ], fetchImpl);
  if (!out) { await redis(env, [["DEL", pendKey]], fetchImpl).catch(() => null);
    return { ok: false, reason: "unavailable" }; }
  return { ok: true, request: pub(rec) };
}

export async function myKeyRequest(env, userId, fetchImpl = fetch) {
  const out = await redis(env,
    [["GET", `mysub:req:pending:${userHash(userId, env)}`]], fetchImpl);
  if (!out) return null;
  if (!out[0]) return { pending: false };
  const got = await redis(env, [["GET", `mysub:req:${out[0]}`]], fetchImpl);
  if (!got?.[0]) return { pending: false };
  try { const r = JSON.parse(got[0]);
    return { pending: r.status === "pending", request: pub(r) }; }
  catch { return { pending: false }; }
}

export async function listKeyRequests(env, fetchImpl = fetch, limit = 20) {
  const ids = await redis(env, [["ZREVRANGE", "mysub:req:index", 0, limit - 1]], fetchImpl);
  if (!ids) return null;
  if (!ids[0]?.length) return [];
  const rows = await redis(env, ids[0].map((id) => ["GET", `mysub:req:${id}`]), fetchImpl);
  if (!rows) return null;
  return rows.map((s) => { try { return pub(JSON.parse(s)); } catch { return null; } })
    .filter(Boolean);
}

/** Admin delete one request from history. Pending pointer removed
 * too (only if it still points at this id) so user can re-request.
 * Granted credits are untouched. */
export async function deleteKeyRequest(env, id, fetchImpl = fetch) {
  if (!/^[0-9a-f]{8}$/.test(String(id || ""))) return { ok: false, reason: "not-found" };
  const got = await redis(env, [["GET", `mysub:req:${id}`]], fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (!got[0]) {
    await redis(env, [["ZREM", "mysub:req:index", id]], fetchImpl);
    return { ok: false, reason: "not-found" };
  }
  let rec; try { rec = JSON.parse(got[0]); } catch { rec = null; }
  const cmds = [["DEL", `mysub:req:${id}`], ["ZREM", "mysub:req:index", id]];
  if (rec?.user) {
    const pend = await redis(env,
      [["GET", `mysub:req:pending:${rec.user}`]], fetchImpl);
    if (pend?.[0] === id) cmds.push(["DEL", `mysub:req:pending:${rec.user}`]);
  }
  const out = await redis(env, cmds, fetchImpl);
  if (!out) return { ok: false, reason: "unavailable" };
  return { ok: true, deleted: id, request: pub(rec) };
}

/** Admin clear all key-request history (pending included; users may
 * re-request, granted credits untouched). */
export async function clearKeyRequests(env, fetchImpl = fetch) {
  const ids = await redis(env, [["ZRANGE", "mysub:req:index", 0, -1]], fetchImpl);
  if (!ids) return { ok: false, reason: "unavailable" };
  const list = ids[0] || [];
  if (!list.length) return { ok: true, deleted: 0 };
  const rows = await redis(env,
    list.map((id) => ["GET", `mysub:req:${id}`]), fetchImpl);
  if (!rows) return { ok: false, reason: "unavailable" };
  const idSet = new Set(list), users = [];
  rows.forEach((s) => { try { const r = JSON.parse(s);
    if (r?.user) users.push(r.user); } catch {} });
  const cmds = [];
  if (users.length) {
    const pends = await redis(env,
      users.map((u) => ["GET", `mysub:req:pending:${u}`]), fetchImpl);
    if (!pends) return { ok: false, reason: "unavailable" };
    pends.forEach((v, i) => { if (idSet.has(v))
      cmds.push(["DEL", `mysub:req:pending:${users[i]}`]); });
  }
  for (const id of list) cmds.push(["DEL", `mysub:req:${id}`]);
  cmds.push(["DEL", "mysub:req:index"]);
  for (let i = 0; i < cmds.length; i += 200) {
    const out = await redis(env, cmds.slice(i, i + 200), fetchImpl);
    if (!out) return { ok: false, reason: "unavailable" };
  }
  return { ok: true, deleted: list.length };
}

async function notify(env, rec, text, fetchImpl) {
  const uid = decryptSecret(env, rec.enc);
  if (!uid || !env?.BOT_TOKEN) return false;
  try {
    const r = await fetchImpl(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: uid, text }),
      signal: AbortSignal.timeout(8000) });
    return !!r.ok;
  } catch { return false; }
}

/** Admin decide one request. Approve grants +1 generation credit. */
export async function decideKeyRequest(env, id, approve, fetchImpl = fetch, now = Date.now()) {
  if (!/^[0-9a-f]{8}$/.test(String(id || ""))) return { ok: false, reason: "not-found" };
  const lockKey = `mysub:req:lock:${id}`;
  const locked = await redis(env, [["SET", lockKey, String(now), "NX", "EX", 30]], fetchImpl);
  if (!locked) return { ok: false, reason: "unavailable" };
  if (locked[0] !== "OK") return { ok: false, reason: "already-processing" };
  try {
    const got = await redis(env, [["GET", `mysub:req:${id}`]], fetchImpl);
    if (!got) return { ok: false, reason: "unavailable" };
    if (!got[0]) return { ok: false, reason: "not-found" };
    let rec; try { rec = JSON.parse(got[0]); } catch { return { ok: false, reason: "not-found" }; }
    if (rec.status !== "pending") return { ok: false, reason: "already-" + rec.status, request: pub(rec) };
    const orig = { ...rec };
    rec.status = approve ? "approved" : "declined"; rec.decided_at = now;
    const out = await redis(env, [
      ["SET", `mysub:req:${id}`, JSON.stringify(rec)],
      ["DEL", `mysub:req:pending:${rec.user}`],
    ], fetchImpl);
    if (!out) return { ok: false, reason: "unavailable" };
    let credits = null;
    if (approve) {
      credits = await grantExtraCredit(rec.user, env, fetchImpl);
      if (credits == null) {
        // Revert so admin can retry cleanly instead of getting stuck approved with 0 credits.
        await redis(env, [
          ["SET", `mysub:req:${id}`, JSON.stringify(orig)],
          ["SET", `mysub:req:pending:${rec.user}`, id, "NX", "EX", 7 * 86400],
        ], fetchImpl).catch(() => null);
        return { ok: false, reason: "credit-failed", request: pub(orig) };
      }
    }
    const notified = await notify(env, rec, approve
      ? "✅ Extra key approved. You have +1 generation — use the App and Generate."
      : "Extra key request declined. Use the App if you still want another key.",
      fetchImpl);
    return { ok: true, request: pub(rec), credits, notified };
  } finally {
    await redis(env, [["DEL", lockKey]], fetchImpl).catch(() => null);
  }
}
