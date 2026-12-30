// wgcf-style Cloudflare WARP registration + WireGuard profile generation.
// Fresh account per request. The private key is generated here, sent only
// to the requesting user by the caller, and never logged or stored.

import { generateKeyPairSync } from "node:crypto";
import { deflateSync } from "node:zlib";
import { bestWarpEndpoint } from "./freeport.js";

// Matched set from ViRb3/wgcf master (Android app 6.38.9 build 5641);
// these rotate together and mismatch can mean HTTP 429.
export const WARP_API = {
  base: "https://api.cloudflareclient.com",
  version: "v0a5641",
  userAgent: "1.1.1.1/6.38.9-5641 (Android 16.0.0)",
  clientVersion: "a-6.38.9-5641",
};
export const WARP_REG_URL = `${WARP_API.base}/${WARP_API.version}/reg`;
export const WARP_COOLDOWN_MS = 60_000;

const B64_KEY = /^[A-Za-z0-9+/]{43}=$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6 = /^[0-9a-fA-F:]+$/;
const ENDPOINT = /^[a-zA-Z0-9.-]+:\d{1,5}$/;

function b64urlToB64(s, clamp = false) {
  const buf = Buffer.from(s, "base64url");
  if (buf.length !== 32) throw new Error("unexpected X25519 key length");
  if (clamp) { buf[0] &= 248; buf[31] &= 127; buf[31] |= 64; } // canonical WG clamping
  return buf.toString("base64");
}

/** X25519 keypair as WireGuard base64 strings (32 raw bytes each). */
export function generateKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const pub = publicKey.export({ format: "jwk" });
  const priv = privateKey.export({ format: "jwk" });
  return { publicKey: b64urlToB64(pub.x), privateKey: b64urlToB64(priv.d, true) };
}

/** Registration payload mirroring current ViRb3/wgcf master. */
export function registrationPayload(publicKey, now = new Date()) {
  return {
    fcm_token: "",
    install_id: "",
    key: publicKey,
    locale: "en_US",
    model: "PC",
    tos: now.toISOString(),
    serial_number: "",
    os_version: "16.0.0",
    key_type: "curve25519",
    tunnel_type: "wireguard",
  };
}

function stripPrefix(addr) {
  return String(addr || "").split("/")[0].trim();
}

/** Validate + normalize a /reg response. Throws on anything unexpected. */
export function parseRegistration(data) {
  const cfg = data?.config;
  const v4 = stripPrefix(cfg?.interface?.addresses?.v4);
  const v6 = stripPrefix(cfg?.interface?.addresses?.v6);
  const peer = cfg?.peers?.[0];
  const peerKey = peer?.public_key;
  let endpoint = peer?.endpoint?.host;
  if (!IPV4.test(v4) || !IPV6.test(v6) || !v6.includes(":")) {
    throw new Error("WARP registration returned invalid addresses");
  }
  if (!B64_KEY.test(peerKey || "")) {
    throw new Error("WARP registration returned invalid peer key");
  }
  if (!ENDPOINT.test(endpoint || "")) endpoint = "engage.cloudflareclient.com:2408";
  // Reserved bytes = client_id (base64, 3 bytes). Shadowrocket/WARP
  // handshake hangs without correct reserved on fresh endpoints.
  let reserved = null;
  try {
    const raw = Buffer.from(String(cfg?.client_id || ""), "base64");
    if (raw.length === 3) reserved = [...raw];
  } catch { /* optional */ }
  return { v4, v6, peerKey, endpoint, reserved };
}

export function buildProfile({ privateKey, v4, v6, peerKey, endpoint, reserved }, server = {}) {
  // IPv4-only by default: ::/0 + IPv6 DNS blackholes AAAA-heavy sites
  // (Facebook) on iOS when WARP v6 path is broken — tunnel connects,
  // sites hang. v6 only when admin explicitly sets allowedIps v4v6.
  const v6on = server.allowedIps === "v4v6";
  const dns = (server.dns || "1.1.1.1, 1.0.0.1").split(",").map(x => x.trim())
    .filter(x => x && (v6on || !x.includes(":"))).join(", ") || "1.1.1.1, 1.0.0.1";
  return [
    "[Interface]",
    `PrivateKey = ${privateKey}`,
    `Address = ${v4}/32${v6on && v6 ? `, ${v6}/128` : ""}`,
    `DNS = ${dns}`,
    `MTU = ${server.mtu ?? 1280}`,
    "",
    "[Peer]",
    `PublicKey = ${peerKey}`,
    ...(Array.isArray(reserved) && reserved.length === 3
      ? [`Reserved = ${reserved.join(", ")}`] : []),
    `AllowedIPs = ${v6on ? "0.0.0.0/0, ::/0" : "0.0.0.0/0"}`,
    `Endpoint = ${endpoint}`,
    `PersistentKeepalive = ${server.keepalive ?? 25}`,
    "",
  ].join("\n");
}
/** Shadowrocket wg:// share link (SR clipboard/subscription format:
 * wg://host:port?publicKey&privateKey&dns&ip&udp=1#name — WARP-Clash-API
 * generateShadowRocketSubFile). SR paste of raw [Interface] conf is
 * unreliable (leading comment breaks detection, hostname endpoint may
 * resolve IPv6-first), so: IP endpoint for fixed engage, reserved
 * bytes included, name in fragment for auto-naming. */
export function buildShadowrocketLink(reg, name, server = {}) {
  return buildShadowrocketLinks(reg, name, server)[0].link;
}

/** SR test variants, same key, different endpoint port / reserved
 * encoding. Audit vs WARP-Clash-API generateShadowRocketSubFile:
 * keys and dns commas are RAW (not URL-encoded) there —
 * wg://162.159.192.1:2408?publicKey=..&privateKey=..&dns=1.1.1.1,1.0.0.1
 * &ip=172.16.0.2&udp=1#name — and no reserved/mtu/ipv6/keepalive.
 * Our previous URLSearchParams encoding (%2B/%2F/%3D keys, %2C dns)
 * imports fine but SR apparently doesn't decode query values, so the
 * private key is corrupted and handshake never completes. SR config
 * syntax uses reserved=1/2/3 (slash), so try that too. Reserved
 * bytes = client_id base64 decoded, byte order as-is (wgcf/sing-box).
 * ISP UDP filtering: ports 500/1701/4500 (IPsec) and 8443 often pass
 * where 2408 is filtered. */
export function buildShadowrocketLinks({ privateKey, v4, peerKey, reserved }, name, server = {}) {
  const dns = (server.dns || "1.1.1.1, 1.0.0.1").split(",").map(x=>x.trim()).filter(x=>!x.includes(":")).join(",") || "1.1.1.1";
  const base = `publicKey=${peerKey}&privateKey=${privateKey}&dns=${dns}&ip=${v4}&udp=1`;
  const r = Array.isArray(reserved) && reserved.length === 3 ? reserved : null;
  const variants = [
    { label: "SR-1 · 162.159.192.1:2408 · exact WARP format", ep: "162.159.192.1:2408", extra: "" },
    { label: "SR-2 · 162.159.192.1:500 · reserved slash", ep: "162.159.192.1:500",
      extra: r ? `&mtu=${server.mtu ?? 1280}&reserved=${r.join("/")}` : `&mtu=${server.mtu ?? 1280}` },
    { label: "SR-3 · 162.159.193.1:1701 · reserved comma", ep: "162.159.193.1:1701",
      extra: r ? `&mtu=${server.mtu ?? 1280}&reserved=${r.join(",")}` : `&mtu=${server.mtu ?? 1280}` },
    { label: "SR-4 · 188.114.97.1:4500 · reserved slash", ep: "188.114.97.1:4500",
      extra: r ? `&mtu=${server.mtu ?? 1280}&reserved=${r.join("/")}` : `&mtu=${server.mtu ?? 1280}` },
    { label: "SR-5 · 162.159.192.1:8443 · reserved slash", ep: "162.159.192.1:8443",
      extra: r ? `&mtu=${server.mtu ?? 1280}&reserved=${r.join("/")}` : `&mtu=${server.mtu ?? 1280}` },
  ];
  return variants.map((v, i) => ({ label: v.label,
    link: `wg://${v.ep}?${base}${v.extra}#${encodeURIComponent(`${name || "WARP"}-SR${i + 1}`)}` }));
}

export function applyPortOverride(endpoint, port) {
  if (!port) return endpoint;
  return String(endpoint).replace(/:\d+$/, `:${port}`);
}

/**
 * Register a fresh free WARP account and return a WireGuard .conf string.
 * Mirrors wgcf: profile is built from GET /reg/{id} re-fetch when possible.
 * Throws a generic Error on any failure; callers must not log the result.
 * Note: wgcf uses a uTLS Android-like ClientHello; plain fetch presents a
 * different TLS fingerprint and Cloudflare may rate-limit/refuse some IPs.
 */
export async function generateWarpAccount(fetchImpl = fetch, { useFreeport = true, server = {} } = {}) {
  const { publicKey, privateKey } = generateKeypair();
  const headers = {
    "User-Agent": WARP_API.userAgent,
    "CF-Client-Version": WARP_API.clientVersion,
    "Content-Type": "application/json; charset=UTF-8",
    Connection: "Keep-Alive",
  };
  const res = await fetchImpl(WARP_REG_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(registrationPayload(publicKey)),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`WARP registration failed (${res.status})`);
  let data = await res.json();
  // Retain for encrypted registry (real expiry/terminate deletes device).
  const account = data?.id && data?.token
    ? { id: String(data.id), token: String(data.token), apiVersion: WARP_API.version } : null;
  if (data?.id && data?.token) {
    try {
      const refetch = await fetchImpl(`${WARP_REG_URL}/${encodeURIComponent(data.id)}`, {
        headers: { ...headers, Authorization: `Bearer ${data.token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (refetch.ok) data = await refetch.json();
    } catch { /* fall back to registration response */ }
  }
  const reg = parseRegistration(data);
  // Best-edge endpoint (validated WARP range, cached, fallback inside).
  reg.endpoint = server.endpointMode === "custom" && server.customEndpoint
    ? server.customEndpoint
    : ["mybest","phonebest"].includes(server.endpointMode)
      ? (server.bestEdgeEndpoint || "engage.cloudflareclient.com:2408")
      : server.endpointMode === "fixed" || !useFreeport
        ? "engage.cloudflareclient.com:2408"
        : await bestWarpEndpoint(fetchImpl);
  reg.endpoint = applyPortOverride(reg.endpoint, server.portOverride);
  return { profile: buildProfile({ privateKey, ...reg }, server), account, reg: { privateKey, ...reg } };
}

export async function generateWarpProfile(fetchImpl = fetch, opts = {}) {
  return (await generateWarpAccount(fetchImpl, opts)).profile;
}

// Best-effort per-user cooldown. Serverless instances are ephemeral and
// may run in parallel, so this throttles casual abuse, not a hard limit.
const lastGenerated = new Map();
const recentGlobal = []; // timestamps, per-instance cap
export const WARP_GLOBAL_PER_HOUR = 30;

/** Returns seconds to wait, or 0 if generation may proceed (and records it). */
export function checkCooldown(userId, now = Date.now()) {
  const key = String(userId ?? "unknown");
  const last = lastGenerated.get(key);
  if (last && now - last < WARP_COOLDOWN_MS) {
    return Math.ceil((WARP_COOLDOWN_MS - (now - last)) / 1000);
  }
  while (recentGlobal.length && now - recentGlobal[0] >= 3_600_000) recentGlobal.shift();
  if (recentGlobal.length >= WARP_GLOBAL_PER_HOUR) return 3600;
  lastGenerated.set(key, now);
  recentGlobal.push(now);
  if (lastGenerated.size > 1000) {
    for (const [k, t] of lastGenerated) if (now - t >= WARP_COOLDOWN_MS) lastGenerated.delete(k);
  }
  return 0;
}

export function _resetCooldowns() {
  lastGenerated.clear();
  recentGlobal.length = 0;
}

/** AmneziaWG profile for a STANDARD WireGuard server (Cloudflare WARP).
 * S1/S2/H1-H4 must match the server, and Cloudflare speaks plain WG,
 * so they stay standard (0/0/1/2/3/4) — randomising them (as for a
 * real AWG server) would break the handshake. Only the client-side
 * junk train Jc/Jmin/Jmax (Amnezia ranges Jc 4-12, Jmin<Jmax<1280)
 * obfuscates: junk packets before handshake fool DPI fingerprinting.
 * Reserved kept; endpoint pinned to engage IP:2408 when hostname. */
export function amneziaParams(rand = Math.random) {
  const ri = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const jmin = ri(40, 90);
  return { jc: ri(4, 12), jmin, jmax: ri(jmin + 60, 1000),
    s1: 0, s2: 0, h1: 1, h2: 2, h3: 3, h4: 4 };
}
export function buildAmneziaProfile(reg, server = {}, rand = Math.random) {
  const p = amneziaParams(rand);
  const endpoint = String(reg.endpoint || "").startsWith("engage.cloudflareclient.com")
    ? "162.159.192.1:2408" : reg.endpoint;
  // AWG always IPv4-only + MTU capped 1280: junk train + v6 blackhole
  // = connects but Facebook/AAAA sites hang (Thio, 2026-12-30).
  const conf = buildProfile({ ...reg, endpoint },
    { ...server, allowedIps: "v4", mtu: Math.min(server.mtu ?? 1280, 1280) });
  return conf.replace("MTU = ", `Jc = ${p.jc}\nJmin = ${p.jmin}\nJmax = ${p.jmax}\n` +
    `S1 = ${p.s1}\nS2 = ${p.s2}\nH1 = ${p.h1}\nH2 = ${p.h2}\nH3 = ${p.h3}\nH4 = ${p.h4}\nMTU = `);
}
/** AmneziaVPN vpn:// import link: base64url(qCompress(conf)) where
 * qCompress = 4-byte BE length + zlib. App reads payload starting
 * [Interface] as a WireGuard/AWG file. */
export function buildAmneziaVpnLink(conf) {
  const raw = Buffer.from(conf, "utf8");
  const head = Buffer.alloc(4); head.writeUInt32BE(raw.length);
  return "vpn://" + Buffer.concat([head, deflateSync(raw)]).toString("base64url");
}

/** AWG fallback variant: MTU 1200 for paths where 1280 fragments. */
export function amneziaMtuVariant(conf, mtu = 1200) {
  return conf.replace(/^MTU = \d+$/m, `MTU = ${mtu}`);
}
