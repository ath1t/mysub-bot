// wgcf-style Cloudflare WARP registration + WireGuard profile generation.
// Fresh account per request. The private key is generated here, sent only
// to the requesting user by the caller, and never logged or stored.

import { generateKeyPairSync } from "node:crypto";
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
  return [
    "[Interface]",
    `PrivateKey = ${privateKey}`,
    `Address = ${v4}/32, ${v6}/128`,
    `DNS = ${server.dns || "1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001"}`,
    `MTU = ${server.mtu ?? 1280}`,
    "",
    "[Peer]",
    `PublicKey = ${peerKey}`,
    ...(Array.isArray(reserved) && reserved.length === 3
      ? [`Reserved = ${reserved.join(", ")}`] : []),
    `AllowedIPs = ${server.allowedIps === "v4" ? "0.0.0.0/0" : "0.0.0.0/0, ::/0"}`,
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
export function buildShadowrocketLink({ privateKey, v4, v6, peerKey, endpoint, reserved }, name, server = {}) {
  const ep = endpoint === "engage.cloudflareclient.com:2408"
    ? "162.159.192.1:2408" : endpoint;
  const q = new URLSearchParams({
    publicKey: peerKey, privateKey,
    dns: (server.dns || "1.1.1.1, 1.0.0.1").split(",").map(x=>x.trim()).filter(x=>!x.includes(":")).join(",") || "1.1.1.1",
    ip: v4, udp: "1", mtu: String(server.mtu ?? 1280),
  });
  if (v6) q.set("ipv6", v6);
  if (Array.isArray(reserved) && reserved.length === 3)
    q.set("reserved", reserved.join(","));
  q.set("keepalive", String(server.keepalive ?? 25));
  // URLSearchParams encodes +/= in keys correctly for SR; fragment = name.
  return `wg://${ep}?${q.toString()}#${encodeURIComponent(name || "WARP")}`;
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
