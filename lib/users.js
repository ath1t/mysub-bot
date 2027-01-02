// Admin user management (Thio 2027-01-02): users derived from keys,
// key requests, bans and a profile registry touched on app open.
// Raw Telegram IDs never stored plain: profile keeps encrypted id,
// everything keyed by the same 16-hex user hash as issuances.
import { redis, userHash, encryptSecret, parseAdminIds,
  setUserBan, deleteIssuance, issuanceLabel } from "./admin.js";
import { grantExtraCredit } from "./ratelimit.js";

const cleanName = (s) => String(s || "").replace(/[^\p{L}\p{N} _.-]/gu, "").slice(0, 40);
const validHash = (h) => /^[0-9a-f]{16}$/.test(String(h || ""));

/** Remember a user profile (name/username/last seen) for admin list. */
export async function touchUser(env, user, fetchImpl = fetch, now = Date.now()) {
  if (!user?.id) return false;
  const h = userHash(user.id, env);
  const prev = await redis(env, [["HGET", "mysub:users", h]], fetchImpl);
  let old = {}; try { old = JSON.parse(prev?.[0] || "{}"); } catch {}
  const rec = { name: cleanName(user.first_name) || old.name || "user",
    username: /^[A-Za-z0-9_]{3,32}$/.test(user.username || "")
      ? user.username : old.username || null,
    enc: old.enc || encryptSecret(env, String(user.id)),
    firstSeen: old.firstSeen || now, lastSeen: now };
  const out = await redis(env,
    [["HSET", "mysub:users", h, JSON.stringify(rec)]], fetchImpl);
  return out !== null;
}

async function allRows(env, index, prefix, fetchImpl) {
  const ids = await redis(env, [["ZRANGE", index, 0, -1]], fetchImpl);
  if (!ids) return null;
  if (!ids[0]?.length) return [];
  const rows = await redis(env, ids[0].map((id) => ["GET", prefix + id]), fetchImpl);
  if (!rows) return null;
  return rows.map((s) => { try { return JSON.parse(s); } catch { return null; } })
    .filter(Boolean);
}

/** Every known user with key/request/ban/credit/limit summary. */
export async function listUsers(env, fetchImpl = fetch, now = Date.now(), preloaded = null) {
  const [keys, requests, profiles, banned] = preloaded
    ? [preloaded.keys, preloaded.requests, preloaded.profiles, preloaded.banned]
    : await Promise.all([
      allRows(env, "mysub:iss:index", "mysub:iss:", fetchImpl),
      allRows(env, "mysub:req:index", "mysub:req:", fetchImpl),
      redis(env, [["HGETALL", "mysub:users"]], fetchImpl),
      redis(env, [["SMEMBERS", "mysub:banned"]], fetchImpl)]);
  if (!keys || !requests || !profiles || !banned) return null;
  const users = new Map();
  const get = (h) => {
    if (!users.has(h)) users.set(h, { hash: h, name: "user", username: null,
      banned: false, keys: 0, activeKeys: 0, requests: 0, pendingRequests: 0,
      credits: 0, monthlyNextAt: null, firstSeen: null, lastSeen: null });
    return users.get(h);
  };
  const flat = profiles[0] || [];
  for (let i = 0; i < flat.length; i += 2) {
    if (!validHash(flat[i])) continue;
    let p; try { p = JSON.parse(flat[i + 1]); } catch { continue; }
    Object.assign(get(flat[i]), { name: p.name || "user",
      username: p.username || null, firstSeen: p.firstSeen || null,
      lastSeen: p.lastSeen || null });
  }
  for (const k of keys) if (validHash(k.user)) {
    const u = get(k.user); u.keys++;
    if (k.status === "active") u.activeKeys++;
    u.firstSeen = Math.min(u.firstSeen || k.ts || now, k.ts || now);
    u.lastSeen = Math.max(u.lastSeen || 0, k.ts || 0) || null;
  }
  for (const r of requests) if (validHash(r.user)) {
    const u = get(r.user); u.requests++;
    if (r.status === "pending") u.pendingRequests++;
    if (r.name && u.name === "user") u.name = r.name;
    if (r.username && !u.username) u.username = r.username;
    u.lastSeen = Math.max(u.lastSeen || 0, r.ts || 0) || null;
  }
  for (const h of banned[0] || []) if (validHash(h)) get(h).banned = true;
  const adminHashes = new Set([...parseAdminIds(env)].map((id) => userHash(id, env)));
  const list = [...users.values()];
  if (list.length) {
    const rows = await redis(env, list.flatMap((u) => [
      ["GET", `mysub:reg:user:${u.hash}:extra`],
      ["GET", `mysub:reg:user:${u.hash}:month`]]), fetchImpl);
    if (!rows) return null;
    list.forEach((u, i) => {
      u.credits = Math.max(0, Number(rows[i * 2]) || 0);
      const claimed = Number(rows[i * 2 + 1]);
      u.monthlyNextAt = claimed > 0 ? claimed + 30 * 86_400_000 : null;
      u.admin = adminHashes.has(u.hash);
    });
  }
  return list.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
}

/** One user: summary + their keys + their requests. */
export async function userDetail(env, hash, fetchImpl = fetch, now = Date.now()) {
  if (!validHash(hash)) return null;
  const [keys, requests, profiles, banned] = await Promise.all([
    allRows(env, "mysub:iss:index", "mysub:iss:", fetchImpl),
    allRows(env, "mysub:req:index", "mysub:req:", fetchImpl),
    redis(env, [["HGETALL", "mysub:users"]], fetchImpl),
    redis(env, [["SMEMBERS", "mysub:banned"]], fetchImpl)]);
  if (!keys || !requests || !profiles || !banned) return null;
  const users = await listUsers(env, fetchImpl, now, { keys, requests, profiles, banned });
  if (!users) return null;
  const user = users.find((u) => u.hash === hash);
  if (!user) return { user: null, keys: [], requests: [] };
  return { user,
    keys: keys.filter((k) => k.user === hash)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .map((k) => ({ id: k.id, name: issuanceLabel(k), type: k.type,
        status: k.status, ts: k.ts || null, expires_at: k.expires_at || null,
        endpoint: k.endpoint || null })),
    requests: requests.filter((r) => r.user === hash)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .map((r) => ({ id: r.id, ts: r.ts, status: r.status })) };
}

/** Admin per-user action: ban/unban/grant/reset/delete-keys. */
export async function userAction(env, hash, op, fetchImpl = fetch) {
  if (!validHash(hash)) return { ok: false, reason: "not-found" };
  if (op === "ban" || op === "unban") {
    const ok = await setUserBan(env, hash, op === "ban", fetchImpl);
    return ok ? { ok: true, op, banned: op === "ban" }
              : { ok: false, reason: "unavailable" };
  }
  if (op === "grant") {
    const credits = await grantExtraCredit(hash, env, fetchImpl);
    return credits == null ? { ok: false, reason: "unavailable" }
                           : { ok: true, op, credits };
  }
  if (op === "reset") { // clear monthly claim; credits untouched
    const out = await redis(env,
      [["DEL", `mysub:reg:user:${hash}:month`]], fetchImpl);
    return out ? { ok: true, op } : { ok: false, reason: "unavailable" };
  }
  if (op === "delete-keys") {
    const keys = await allRows(env, "mysub:iss:index", "mysub:iss:", fetchImpl);
    if (!keys) return { ok: false, reason: "unavailable" };
    let deleted = 0, failed = 0;
    for (const k of keys.filter((x) => x.user === hash)) {
      const r = await deleteIssuance(env, k.id, fetchImpl);
      if (r.ok) deleted++; else failed++;
    }
    return { ok: failed === 0, op, deleted, failed,
      reason: failed ? "some keys failed" : undefined };
  }
  return { ok: false, reason: "unknown op" };
}
