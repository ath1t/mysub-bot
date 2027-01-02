// Device edge probe: Mini App from the user's device, then FPWG
// generation uses device-best edges. Signals (Thio 2026-12-31, all 5):
// 1 reachability outcome per edge — answered (TCP+TLS completed,
//   opaque response) vs refused (fast reject: host reachable, no TLS
//   service) vs timeout (ISP dropped it = dead). Answered ranks first,
//   timeouts are excluded. Honest limit: browser cannot do UDP/QUIC,
//   so this is NOT a MASQUE/WG handshake — Hiddify scanner still on.
// 2 dead edges remembered per user (7d) and skipped next probe.
// 3 ISP port learning: per-user port success rates order candidates.
// 4 burst speed test on top-3 MASQUE (sequential req/s) breaks ties.
// 5 re-probe button on the subscription message when FPWG fails.
import { createHmac, timingSafeEqual } from "node:crypto";
import { validMasqueEdge, validWgEdge } from "./freeport.js";
import { redis, userHash } from "./admin.js";

export const PROBE_URL = "https://mysub-bot.vercel.app/probe.html";
export const DEVICE_EDGE_TTL_MS = 10 * 60_000; // stale -> Freeport fallback

// Candidates probed from the device (duplicated in public/probe.html).
export const PROBE_ROUNDS = 3; // top edges re-probed; median wins
export const PROBE_CANDIDATES = [
  ...["162.159.198.1", "162.159.198.2", "162.159.199.1", "162.159.199.2"]
    .flatMap((addr) => [443, 8443, 4443, 8095].map((port) =>
      ({ kind: "masque", addr, port }))),
  ...["162.159.192.1", "162.159.193.1", "162.159.194.1", "162.159.195.1",
      "188.114.96.1", "188.114.97.1", "188.114.98.1", "188.114.99.1"]
    .flatMap((addr) => [2408, 500, 1701, 4500, 8443].map((port) =>
      ({ kind: "wg", addr, port }))),
];

const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y), m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

/** Rank probe samples separately per kind. Answered (TLS completed)
 * first by median ms (burst rps discounts effective ms up to 33%),
 * then refused; timeout-only edges are dead and excluded. Repeat
 * rounds beat one lucky sample. Invalid rows dropped. */
export function rankDeviceEdges(results) {
  const groups = new Map();
  if (!Array.isArray(results)) return { masque: [], wg: [] };
  for (const r of results.slice(0, 256)) { // oversize: truncate, never dead-end
    const e = { addr: String(r?.addr || ""), port: Number(r?.port) };
    const kind = r?.kind === "masque" && validMasqueEdge(e) ? "masque"
      : r?.kind === "wg" && validWgEdge(e) ? "wg" : null;
    if (!kind) continue;
    const k = `${kind}|${e.addr}|${e.port}`;
    if (!groups.has(k)) groups.set(k, { kind, ...e, all: [], refused: 0,
      timeouts: 0, rps: 0 });
    const g = groups.get(k);
    const rps = Number(r?.rps);
    if (Number.isFinite(rps) && rps > 0 && rps <= 100) g.rps = Math.max(g.rps, rps);
    const outcome = r?.outcome || "answered"; // legacy rows: answered
    if (outcome === "timeout") { g.timeouts++; continue; }
    if (outcome === "refused") { g.refused++; continue; }
    const ms = Number(r?.ms);
    if (!Number.isFinite(ms) || ms < 0 || ms > 10_000) continue;
    if (g.all.length < PROBE_ROUNDS + 2) g.all.push(ms);
  }
  const rank = (kind) => [...groups.values()].filter((g) => g.kind === kind)
    .filter((g) => g.all.length || g.refused) // timeout-only = dead
    .map((g) => {
      const ms = g.all.length ? median(g.all) : 9_999;
      return { addr: g.addr, port: g.port, ms,
        min: g.all.length ? Math.min(...g.all) : ms,
        samples: g.all.length, answered: g.all.length,
        refused: g.refused, timeouts: g.timeouts, rps: g.rps,
        effective: ms / (1 + Math.min(g.rps, 10) / 20) };
    })
    .sort((a, b) => (b.answered > 0) - (a.answered > 0) ||
      a.effective - b.effective || b.samples - a.samples || a.min - b.min);
  return { masque: rank("masque"), wg: rank("wg") };
}

const KNOWN_PROBE_PORTS = new Set(PROBE_CANDIDATES.map((c) => c.port));

/** Learn per-user profile from raw results: dead edges (timeout-only)
 * + port success stats for ISP-aware ordering. Pure; validated. */
export function learnProfile(results, prev = null, now = Date.now()) {
  const dead = new Map((prev?.dead || []).filter((d) =>
    now - d.ts < DEAD_TTL_MS).map((d) => [`${d.kind}|${d.addr}|${d.port}`, d]));
  const ports = {};
  for (const [port, s] of Object.entries(prev?.ports || {})) {
    if (KNOWN_PROBE_PORTS.has(Number(port)) && s && typeof s === "object")
      ports[port] = { ok: Number(s.ok) || 0, dead: Number(s.dead) || 0 };
  }
  const seen = new Map();
  if (Array.isArray(results)) for (const r of results.slice(0, 256)) {
    const e = { addr: String(r?.addr || ""), port: Number(r?.port) };
    const kind = r?.kind === "masque" && validMasqueEdge(e) ? "masque"
      : r?.kind === "wg" && validWgEdge(e) ? "wg" : null;
    if (!kind) continue;
    const k = `${kind}|${e.addr}|${e.port}`;
    if (!seen.has(k)) seen.set(k, { kind, ...e, ok: 0, timeout: 0 });
    const g = seen.get(k);
    if ((r?.outcome || "answered") === "timeout") g.timeout++; else g.ok++;
  }
  for (const [k, g] of seen) {
    if (KNOWN_PROBE_PORTS.has(g.port)) {
      const p = ports[g.port] || { ok: 0, dead: 0 };
      if (g.ok) p.ok++; else p.dead++;
      ports[g.port] = p;
    }
    if (g.ok) dead.delete(k); else dead.set(k, { ...g, ts: now });
  }
  return { dead: [...dead.values()].slice(-80), ports, ts: now };
}
export const DEAD_TTL_MS = 7 * 24 * 3600_000;

/** Probe plan from a learned profile: dead edges to skip + ports
 * ordered by ISP success rate (allowed ports probed first). */
export function planFromProfile(profile, now = Date.now()) {
  const skip = (profile?.dead || []).filter((d) => now - d.ts < DEAD_TTL_MS)
    .map((d) => `${d.kind}|${d.addr}|${d.port}`);
  const portOrder = Object.entries(profile?.ports || {})
    .map(([port, s]) => ({ port: Number(port),
      rate: s.ok + s.dead ? s.ok / (s.ok + s.dead) : 0.5, n: s.ok + s.dead }))
    .sort((a, b) => b.rate - a.rate || b.n - a.n).map((x) => x.port);
  return { skip, portOrder };
}

/** Validate probe results; return {masque:{h3,h2}, wg} best edges or null.
 * h3 = best MASQUE median, h2 = next distinct MASQUE edge (fallback). */
export function pickDeviceEdges(results) {
  const { masque, wg } = rankDeviceEdges(results);
  if (!masque.length && !wg.length) return null;
  const strip = (e) => e ? { addr: e.addr, port: e.port } : null;
  return {
    masque: masque.length
      ? { h3: strip(masque[0]), h2: strip(masque[1] || masque[0]) } : null,
    wg: strip(wg[0]),
  };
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
  const age = now / 1000 - authDate;
  if (!Number.isFinite(authDate) || age > 3600 || age < -60) return null;
  try {
    const user = JSON.parse(params.get("user") || "null");
    return user && Number.isInteger(user.id) && user.id > 0 ? user : null;
  } catch { return null; }
}

const key = (env, userId) => `mysub:device-edges:${userHash(userId, env)}`;
const profileKey = (env, userId) => `mysub:probe-profile:${userHash(userId, env)}`;

export async function getProbeProfile(env, userId, fetchImpl = fetch) {
  const out = await redis(env, [["GET", profileKey(env, userId)]], fetchImpl);
  try { return JSON.parse(out?.[0] || "null"); } catch { return null; }
}
/** Authenticated probe plan (dead-edge skip + ISP port order). */
export async function probePlan(env, body, fetchImpl = fetch, now = Date.now()) {
  const user = verifyInitData(body?.initData, env?.BOT_TOKEN, now);
  if (!user) return { ok: false, status: 401 };
  const profile = await getProbeProfile(env, user.id, fetchImpl).catch(() => null);
  return { ok: true, ...planFromProfile(profile, now) };
}

export async function storeDeviceEdges(env, userId, edges, fetchImpl = fetch, now = Date.now()) {
  const out = await redis(env, [["SET", key(env, userId),
    JSON.stringify({ edges, ts: now }), "EX", Math.floor(DEVICE_EDGE_TTL_MS / 1000)]],
    fetchImpl);
  return out !== null;
}

/** Fresh stored device edges, or null (skipped/failed/stale -> Freeport). */
export async function getDeviceEdges(env, userId, fetchImpl = fetch, now = Date.now()) {
  const out = await redis(env, [["GET", key(env, userId)]], fetchImpl);
  try {
    const parsed = JSON.parse(out?.[0] || "null");
    if (!parsed || now - parsed.ts > DEVICE_EDGE_TTL_MS) return null;
    // Re-validate stored edges before they reach a config.
    const e = parsed.edges;
    const masque = e?.masque?.h3 && validMasqueEdge(e.masque.h3)
      ? { h3: e.masque.h3, h2: validMasqueEdge(e.masque.h2) ? e.masque.h2 : e.masque.h3 }
      : null;
    const wg = e?.wg && validWgEdge(e.wg) ? e.wg : null;
    return masque || wg ? { masque, wg } : null;
  } catch { return null; }
}

/** Full probe intake: auth + validate + store. No secrets.
 * Any authenticated user (non-admin monthly limit applies in
 * handleUsque); admin unlimited. */
/** Idempotency claim for one Mini App submission (probeId from the
 * client, reused across its retries): a lost response + retry must
 * not generate twice / burn the monthly claim twice. Returns
 * "claimed" | "duplicate" | "unavailable" (Redis down: proceed —
 * availability over dedupe). Pending claim TTL 90s > maxDuration. */
export async function claimProbe(env, userId, probeId, fetchImpl = fetch) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(probeId || ""))) return "unavailable";
  const k = `mysub:probe-claim:${userHash(userId, env)}:${probeId}`;
  const out = await redis(env, [["SET", k, "pending", "NX", "EX", 90]], fetchImpl)
    .catch(() => null);
  if (out === null) return "unavailable";
  if (out[0] === "OK") return "claimed";
  const cur = await redis(env, [["GET", k]], fetchImpl).catch(() => null);
  return cur?.[0] === "done" ? "duplicate" : "pending";
}
export async function settleProbe(env, userId, probeId, ok, fetchImpl = fetch) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(probeId || ""))) return;
  const k = `mysub:probe-claim:${userHash(userId, env)}:${probeId}`;
  // Success: keep claim 10min so late retries dedupe. Failure: release
  // so the client's retry / Freeport fallback can really generate.
  await redis(env, [ok ? ["SET", k, "done", "EX", 600] : ["DEL", k]], fetchImpl)
    .catch(() => null);
}

export async function acceptProbe(env, body, fetchImpl = fetch, now = Date.now()) {
  const user = verifyInitData(body?.initData, env?.BOT_TOKEN, now);
  if (!user) return { ok: false, status: 401, reason: "bad-initdata" };
  // Never a dead-end: all-timeout / empty / malformed results (or an
  // explicit Freeport-fallback request) still generate, with
  // Freeport edges. edges=null tells handleUsque to fall back.
  const edges = body?.fallback ? null : pickDeviceEdges(body?.results);
  const learn = (async () => {
    const prev = await getProbeProfile(env, user.id, fetchImpl).catch(() => null);
    await redis(env, [["SET", profileKey(env, user.id),
      JSON.stringify(learnProfile(body?.results, prev, now)), "EX", 30 * 24 * 3600]],
      fetchImpl).catch(() => null);
  })();
  await Promise.all([
    edges ? storeDeviceEdges(env, user.id, edges, fetchImpl, now).catch(() => false)
      : Promise.resolve(false),
    learn,
  ]);
  return { ok: true, userId: user.id, edges, fallback: !edges };
}
