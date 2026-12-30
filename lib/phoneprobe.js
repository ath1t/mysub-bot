// Phone probe: Mini App measures WARP endpoint reachability from
// Thio's own phone/ISP (the path that matters) and reports ranked
// results. HONEST LIMIT: browser fetch timing is TCP/TLS reachability
// proxy only — WireGuard UDP handshake can't be tested from a web
// page. A fast/reachable edge here is likelier to work, not proof.
// Results arrive via POST /api/probe with Telegram initData (HMAC
// validated, admin-only) because WebApp.sendData only works for
// Mini Apps launched from a reply-keyboard button, not inline
// web_app buttons. web_app_data messages are also accepted.
import { createHmac, timingSafeEqual } from "node:crypto";
import { redis, registryConfigured, isAdmin } from "./admin.js";
import { FALLBACK_ENDPOINT, isWarpEndpoint } from "./freeport.js";

export const PHONE_PROBE_KEY = "mysub:phoneprobe";
export const PHONE_PROBE_STALE_MS = 7 * 24 * 3_600_000;
const MASQUE_HOSTS = ["162.159.198.1", "162.159.198.2"];

/** Validate a probe payload from the Mini App. Returns {ok, record}
 *  or {ok:false,error}. Only WARP-range WG IPs / engage / MASQUE
 *  hosts survive; latencies clamped; best = fastest WG candidate. */
export function validateProbePayload(data, now = Date.now()) {
  const bad = (error) => ({ ok: false, error });
  if (!data || data.type !== "phone-probe" || !Array.isArray(data.results))
    return bad("bad payload");
  if (data.results.length < 1 || data.results.length > 80) return bad("bad results");
  const seen = new Set(), results = [];
  for (const r of data.results) {
    const host = String(r?.host || "").trim().toLowerCase();
    const kind = MASQUE_HOSTS.includes(host) ? "masque" : "wg";
    const valid = host === "engage.cloudflareclient.com" ||
      MASQUE_HOSTS.includes(host) || isWarpEndpoint(host, 2408);
    if (!valid || seen.has(host)) continue; // poisoned/dup entries dropped
    seen.add(host);
    const ms = typeof r?.latencyMs === "number" ? r.latencyMs : NaN; // null timeout != 0ms
    results.push({ host, kind,
      latencyMs: Number.isFinite(ms) && ms >= 0 && ms <= 30_000 ? Math.round(ms) : null,
      status: ["reachable", "timeout", "refused"].includes(r?.status) ? r.status : "timeout" });
  }
  if (!results.length) return bad("no valid endpoints");
  results.sort((a, b) => (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity));
  let best = null;
  for (const r of results) {
    if (r.kind !== "wg" || !Number.isFinite(r.latencyMs)) continue;
    best = r.host === "engage.cloudflareclient.com" ? FALLBACK_ENDPOINT : `${r.host}:2408`;
    break;
  }
  return { ok: true, record: { at: now, results: results.slice(0, 20), best } };
}

export async function storePhoneProbe(env, record, fetchImpl = fetch) {
  if (!registryConfigured(env)) return false;
  return (await redis(env,
    [["SET", PHONE_PROBE_KEY, JSON.stringify(record)]], fetchImpl)) !== null;
}
export async function getPhoneProbe(env, fetchImpl = fetch) {
  if (!registryConfigured(env)) return null;
  const out = await redis(env, [["GET", PHONE_PROBE_KEY]], fetchImpl);
  try { return out?.[0] ? JSON.parse(out[0]) : null; } catch { return null; }
}
/** Endpoint for mode "phonebest": fresh phone best, else engage. */
export async function phoneBestEndpoint(env, fetchImpl = fetch, now = Date.now()) {
  const rec = await getPhoneProbe(env, fetchImpl);
  if (!rec || now - rec.at > PHONE_PROBE_STALE_MS || !rec.best)
    return FALLBACK_ENDPOINT;
  return rec.best;
}

/** Validate Telegram Mini App initData (HMAC-SHA256 per docs) and
 *  return the user object, or null. Freshness: auth_date <= 1h. */
export function validateInitData(initData, botToken, now = Date.now()) {
  try {
    if (!initData || !botToken) return null;
    const params = new URLSearchParams(String(initData));
    const hash = params.get("hash");
    if (!hash) return null;
    params.delete("hash");
    const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
    const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
    const calc = createHmac("sha256", secret).update(check).digest("hex");
    const a = Buffer.from(calc), b = Buffer.from(hash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const authDate = Number(params.get("auth_date")) * 1000;
    if (!Number.isFinite(authDate) || now - authDate > 3_600_000) return null;
    const user = JSON.parse(params.get("user") || "null");
    return user?.id ? user : null;
  } catch { return null; }
}

/** Full intake: initData -> admin gate -> validate -> store.
 *  Returns {status, body} for the API route. */
export async function handleProbePost(env, body, fetchImpl = fetch, now = Date.now()) {
  const user = validateInitData(body?.initData, env?.BOT_TOKEN, now);
  if (!user) return { status: 401, body: { ok: false, error: "bad initData" } };
  if (!isAdmin(user.id, env)) return { status: 403, body: { ok: false, error: "admin only" } };
  const v = validateProbePayload(body?.payload, now);
  if (!v.ok) return { status: 400, body: { ok: false, error: v.error } };
  const stored = await storePhoneProbe(env, v.record, fetchImpl);
  if (!stored) return { status: 503, body: { ok: false, error: "registry unavailable" } };
  return { status: 200, body: { ok: true, best: v.record.best } };
}
