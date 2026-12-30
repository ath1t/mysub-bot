// Phone edge probe: Mini App fetch-timing from Thio's phone, then
// FPWG generation uses phone-best edges. Honest limit: browser fetch
// timing is NOT a WireGuard/MASQUE handshake — it only ranks which
// WARP edges answer fastest from his ISP. Hiddify scanner still on.
import { createHmac, timingSafeEqual } from "node:crypto";
import { validMasqueEdge, validWgEdge } from "./freeport.js";
import { isAdmin, redis, userHash } from "./admin.js";

export const PROBE_URL = "https://mysub-bot.vercel.app/probe.html";
export const PHONE_EDGE_TTL_MS = 10 * 60_000; // stale -> Freeport fallback

// Candidates probed from the phone (duplicated in public/probe.html).
export const PROBE_CANDIDATES = [
  ...[1, 2].flatMap((n) => [443, 8443, 4443].map((port) =>
    ({ kind: "masque", addr: `162.159.198.${n}`, port }))),
  ...["162.159.192.1", "162.159.193.1", "162.159.194.1", "188.114.97.1"]
    .flatMap((addr) => [2408, 500, 1701, 4500].map((port) =>
      ({ kind: "wg", addr, port }))),
];

/** Validate probe results; return {masque:{h3,h2}, wg} best edges or null. */
export function pickPhoneEdges(results) {
  if (!Array.isArray(results) || !results.length || results.length > 64) return null;
  const clean = [];
  for (const r of results) {
    const e = { addr: String(r?.addr || ""), port: Number(r?.port) };
    const ms = Number(r?.ms);
    if (!Number.isFinite(ms) || ms < 0 || ms > 10_000) continue;
    if (r?.kind === "masque" && validMasqueEdge(e)) clean.push({ ...e, kind: "masque", ms });
    else if (r?.kind === "wg" && validWgEdge(e)) clean.push({ ...e, kind: "wg", ms });
    // out-of-WARP-range / malformed rows silently dropped
  }
  const best = (kind) => clean.filter((e) => e.kind === kind)
    .sort((a, b) => a.ms - b.ms)[0] || null;
  const m = best("masque"), w = best("wg");
  if (!m && !w) return null;
  const strip = (e) => e ? { addr: e.addr, port: e.port } : null;
  return { masque: m ? { h3: strip(m), h2: strip(m) } : null, wg: strip(w) };
}

/** Verify Telegram Mini App initData HMAC + freshness. Returns user or null. */
export function verifyInitData(initData, botToken, now = Date.now()) {
  if (typeof initData !== "string" || !initData || initData.length > 4096 || !botToken)
    return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => a < b ? -1 : 1)
    .map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const calc = createHmac("sha256", secret).update(check).digest();
  if (!timingSafeEqual(calc, Buffer.from(hash, "hex"))) return null;
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || Math.abs(now / 1000 - authDate) > 3600) return null;
  try {
    const user = JSON.parse(params.get("user") || "null");
    return user && Number.isInteger(user.id) ? user : null;
  } catch { return null; }
}

const key = (env, userId) => `mysub:phone-edges:${userHash(userId, env)}`;

export async function storePhoneEdges(env, userId, edges, fetchImpl = fetch, now = Date.now()) {
  const out = await redis(env, [["SET", key(env, userId),
    JSON.stringify({ edges, ts: now }), "EX", Math.floor(PHONE_EDGE_TTL_MS / 1000)]],
    fetchImpl);
  return out !== null;
}

/** Fresh stored phone edges, or null (skipped/failed/stale -> Freeport). */
export async function getPhoneEdges(env, userId, fetchImpl = fetch, now = Date.now()) {
  const out = await redis(env, [["GET", key(env, userId)]], fetchImpl);
  try {
    const parsed = JSON.parse(out?.[0] || "null");
    if (!parsed || now - parsed.ts > PHONE_EDGE_TTL_MS) return null;
    // Re-validate stored edges before they reach a config.
    const e = parsed.edges;
    const masque = e?.masque?.h3 && validMasqueEdge(e.masque.h3)
      ? { h3: e.masque.h3, h2: validMasqueEdge(e.masque.h2) ? e.masque.h2 : e.masque.h3 }
      : null;
    const wg = e?.wg && validWgEdge(e.wg) ? e.wg : null;
    return masque || wg ? { masque, wg } : null;
  } catch { return null; }
}

/** Full probe intake: auth + admin + validate + store. No secrets. */
export async function acceptProbe(env, body, fetchImpl = fetch, now = Date.now()) {
  const user = verifyInitData(body?.initData, env?.BOT_TOKEN, now);
  if (!user) return { ok: false, status: 401, reason: "bad-initdata" };
  if (!isAdmin(user.id, env)) return { ok: false, status: 403, reason: "not-admin" };
  const edges = pickPhoneEdges(body?.results);
  if (!edges) return { ok: false, status: 400, reason: "no-valid-edges" };
  await storePhoneEdges(env, user.id, edges, fetchImpl, now).catch(() => false);
  return { ok: true, userId: user.id, edges };
}
