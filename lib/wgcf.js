// Fresh Cloudflare WARP WireGuard account + Shadowrocket wg:// link
// (MYWG/FPWG 2/2) and AmneziaWG conf helpers.
// Registration mirrors wgcf: POST /v0a5641/reg with X25519 key.
// Conf contains private key; sent only to requester, never logged.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import net from "node:net";

export const WG_API = {
  base: "https://api.cloudflareclient.com",
  version: "v0a5641",
  userAgent: "okhttp/3.12.1",
  clientVersion: "a-6.10-2158",
};
export const WG_REG_URL = `${WG_API.base}/${WG_API.version}/reg`;
// IP, not engage hostname: AmneziaVPN resolves hostName itself and
// hostname endpoints failed import/connect on Thio's iPhone while
// the same conf worked in Shadowrocket/Hiddify (2026-12-30).
export const WG_FALLBACK_ENDPOINT = "162.159.192.1:2408";
// MYWG endpoint rotation (2026-12-31): Amnezia imported/connected
// but no internet on 192.1:2408. Rotate per generation across
// known WARP WG edges/ports; regenerate = new endpoint to try.
export const WG_ENDPOINTS = [
  "162.159.192.1:2408", "162.159.193.1:2408",
  "188.114.96.1:2408", "162.159.192.1:500",
  "162.159.193.1:1701", "188.114.97.1:4500",
];
export function pickWgEndpoint(rand = randomBytes) {
  return WG_ENDPOINTS[rand(2).readUInt16BE(0) % WG_ENDPOINTS.length];
}

const raw32 = (der) => der.subarray(der.length - 32).toString("base64");
export function generateWgKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    privateKey: raw32(privateKey.export({ type: "pkcs8", format: "der" })),
    publicKey: raw32(publicKey.export({ type: "spki", format: "der" })),
  };
}

export function wgRegistrationPayload(publicKey, now = new Date(), rand = randomBytes) {
  return {
    key: publicKey,
    install_id: rand(11).toString("base64url"),
    fcm_token: `${rand(11).toString("base64url")}:APA91b${rand(67).toString("base64url")}`,
    tos: now.toISOString().replace(/\.\d{3}Z$/, ".000+00:00"),
    model: "PC",
    serial_number: rand(8).toString("hex"),
    os_version: "",
    key_type: "curve25519",
    tunnel_type: "wireguard",
    locale: "en_US",
  };
}

/** Reserved bytes without a Reserved line (2026-12-31): Amnezia
 * parser rejects [Peer] Reserved, and I1-I5 cannot set WG header
 * bytes 1-3. But H1-H4 ARE the uint32 message-type word: WARP puts
 * client_id bytes in bytes 1-3, so H<n> = n | b0<<8 | b1<<16 |
 * b2<<24 sends exactly the reserved bytes AND matches the server's
 * H2/H4 replies. Without them handshake may pass, no data flows. */
export function reservedFromClientId(clientId) {
  try {
    const b = Buffer.from(String(clientId || ""), "base64");
    return b.length >= 3 ? [b[0], b[1], b[2]] : null;
  } catch { return null; }
}
export function warpHeaders(reserved) {
  if (!reserved) return [1, 2, 3, 4];
  const [b0, b1, b2] = reserved;
  return [1, 2, 3, 4].map((n) =>
    (n + (b0 << 8) + (b1 << 16) + b2 * 0x1000000) >>> 0);
}

/** AmneziaWG junk params, randomised per issuance (Amnezia ranges).
 * WARP is a standard WG server, so S1/S2/H1-H4 must stay standard
 * 0/0; H1-H4 = WARP reserved-encoded types (see above). */
export function amneziaJunk(rand = randomBytes) {
  const r = (min, max) => min + (rand(2).readUInt16BE(0) % (max - min + 1));
  // Small junk only (2026-12-31, Thio no-internet): Jmax up to
  // 1000 / Jc up to 12 made large pre-handshake bursts likely to
  // trip ISP DPI/fragmentation. AWG defaults are Jc~4 Jmin40
  // Jmax70; stay in that envelope.
  const jmin = r(40, 50);
  return { jc: r(3, 5), jmin, jmax: r(jmin + 10, 70) };
}

export function buildWgConf({ privateKey, addressV4, peerPublicKey, endpoint, junk, reserved }) {
  if (!privateKey || net.isIP(String(addressV4 || "")) !== 4 || !peerPublicKey) {
    throw new Error("WARP registration returned invalid config");
  }
  const j = junk || amneziaJunk();
  const [h1, h2, h3, h4] = warpHeaders(reserved);
  const lines = [
    "[Interface]",
    `PrivateKey = ${privateKey}`,
    `Address = ${addressV4}/32`,
    "DNS = 1.1.1.1, 1.0.0.1",
    "MTU = 1200",
    `Jc = ${j.jc}`,
    `Jmin = ${j.jmin}`,
    `Jmax = ${j.jmax}`,
    "S1 = 0",
    "S2 = 0",
    `H1 = ${h1}`,
    `H2 = ${h2}`,
    `H3 = ${h3}`,
    `H4 = ${h4}`,
    "",
    "[Peer]",
    `PublicKey = ${peerPublicKey}`,
    "AllowedIPs = 0.0.0.0/0",
    `Endpoint = ${endpoint || WG_FALLBACK_ENDPOINT}`,
    "PersistentKeepalive = 25",
  ];
  return lines.join("\n") + "\n";
}

/** AmneziaVPN vpn:// key, exact amnezia-client 5.1 schema
 * (ImportController::extractWireGuardConfig): container
 * "amnezia-awg" (NOT "amneziawg" - unknown container imports as
 * no-protocol / Error 101 on Thio's iPhone 2026-12-31), awg
 * {last_config JSON string, isThirdPartyConfig, port string,
 * transport_proto udp}; last_config {config, hostName, port
 * number, client_priv_key, client_ip, server_pub_key,
 * persistent_keep_alive, mtu string, allowed_ips array, AWG
 * keys as strings}. Wire: base64url-no-pad(qCompress(JSON)). */
export function buildAmneziaVpnLink(conf, name) {
  const entries = {};
  for (const line of String(conf).split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("[") || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i > 0) entries[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  const endpoint = entries.Endpoint || WG_FALLBACK_ENDPOINT;
  const m = endpoint.match(/^(.*):(\d+)$/);
  const host = (m ? m[1] : endpoint).replace(/^\[|\]$/g, "");
  const port = m ? Number(m[2]) : 51820;
  const last = { config: conf, hostName: host, port };
  if (entries.PrivateKey) last.client_priv_key = entries.PrivateKey;
  if (entries.Address) last.client_ip = entries.Address;
  if (entries.PresharedKey) last.psk_key = entries.PresharedKey;
  if (entries.PublicKey) last.server_pub_key = entries.PublicKey;
  if (entries.PersistentKeepalive)
    last.persistent_keep_alive = entries.PersistentKeepalive;
  last.mtu = entries.MTU || "1200";
  last.allowed_ips = (entries.AllowedIPs || "").split(",")
    .map((x) => x.trim()).filter(Boolean);
  for (const k of ["Jc","Jmin","Jmax","S1","S2","S3","S4",
    "H1","H2","H3","H4","I1","I2","I3","I4","I5"])
    if (entries[k] !== undefined) last[k] = entries[k];
  const top = {
    containers: [{ container: "amnezia-awg", awg: {
      last_config: JSON.stringify(last, null, 2),
      isThirdPartyConfig: true,
      port: String(port),
      transport_proto: "udp",
    } }],
    defaultContainer: "amnezia-awg",
    description: name || "AmneziaWG",
    hostName: host,
  };
  const dns = (entries.DNS || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (dns[0]) top.dns1 = dns[0];
  if (dns[1]) top.dns2 = dns[1];
  const json = Buffer.from(JSON.stringify(top), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return "vpn://" + Buffer.concat([head, deflateSync(json, { level: 9 })])
    .toString("base64url").replace(/=+$/, "");
}

/** Inverse of buildAmneziaVpnLink (tests / verification). */
export function decodeAmneziaVpnLink(link) {
  const body = String(link).trim().replace(/^vpn:\/\//, "");
  const bytes = Buffer.from(body, "base64url");
  if (bytes.length < 5) throw new Error("vpn link too short");
  const declared = bytes.readUInt32BE(0);
  const json = inflateSync(bytes.subarray(4));
  if (json.length !== declared) throw new Error("vpn link length mismatch");
  return JSON.parse(json.toString("utf8"));
}


/** Shadowrocket wg:// link with AmneziaWG obfuscation
 * (device-checked format, rospanel awg_link.go AWGShadowrocketLink):
 * obfs=amneziawg & obfsParam=<URL-encoded JSON of strings
 * jc/jmin/jmax/s1-s4/h1-h4>, H bands "min-max" even single value.
 * Junk small (Jc3-5 Jmin40-50 Jmax<=70), S1-S4=0 (WARP standard
 * server), H1-H4 encode Reserved bytes (warpHeaders). Query
 * percent-encoded via URLSearchParams — RAW base64 keys contain
 * "+", form parsing decodes to space, corrupting key. reserved
 * comma-separated, ip /32, keepalive, dual DNS, name fragment. */
export function buildShadowrocketLink({ privateKey, addressV4, peerPublicKey,
    endpoint, reserved, name, junk }) {
  const ep = String(endpoint || WG_FALLBACK_ENDPOINT);
  if (!privateKey || net.isIP(String(addressV4 || "")) !== 4 || !peerPublicKey ||
      !/^[A-Za-z0-9.-]+:\d{1,5}$/.test(ep)) {
    throw new Error("WARP registration returned invalid config");
  }
  const q = new URLSearchParams({
    publicKey: peerPublicKey,
    privateKey,
    dns: "1.1.1.1,1.0.0.1",
    ip: `${addressV4}/32`,
    mtu: "1280",
    keepalive: "25",
    udp: "1",
  });
  if (Array.isArray(reserved) && reserved.length === 3)
    q.set("reserved", reserved.join(","));
  const j = junk || amneziaJunk();
  const [h1, h2, h3, h4] = warpHeaders(reserved);
  const band = (h) => `${h}-${h}`;
  q.set("obfs", "amneziawg");
  q.set("obfsParam", JSON.stringify({
    h1: band(h1), h2: band(h2), h3: band(h3), h4: band(h4),
    jc: String(j.jc), jmax: String(j.jmax), jmin: String(j.jmin),
    s1: "0", s2: "0", s3: "0", s4: "0",
  }));
  return `wg://${ep}?${q.toString()}#${encodeURIComponent(name || "MYWG")}`;
}

/** Register fresh WARP WG account. Returns {conf, account} — account
 * retained encrypted by caller for expiry/delete; never log conf. */
export async function generateWgAccount(endpoint, fetchImpl = fetch) {
  const { privateKey, publicKey } = generateWgKeypair();
  const res = await fetchImpl(WG_REG_URL, {
    method: "POST",
    headers: {
      "User-Agent": WG_API.userAgent,
      "CF-Client-Version": WG_API.clientVersion,
      "Content-Type": "application/json; charset=UTF-8",
      Connection: "Keep-Alive",
    },
    body: JSON.stringify(wgRegistrationPayload(publicKey)),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`WARP WG registration failed (${res.status})`);
  const data = await res.json();
  const cfg = data?.config;
  const addressV4 = String(cfg?.interface?.addresses?.v4 || "").split("/")[0].trim();
  const peerPublicKey = cfg?.peers?.[0]?.public_key;
  if (!data?.id || !data?.token) throw new Error("WARP WG registration missing id/token");
  const reserved = reservedFromClientId(cfg?.client_id);
  let conf;
  try {
    conf = buildWgConf({ privateKey, addressV4, peerPublicKey, endpoint, reserved });
  } catch (e) {
    await fetchImpl(`${WG_REG_URL}/${encodeURIComponent(data.id)}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${data.token}`,
        "User-Agent": WG_API.userAgent,
        "CF-Client-Version": WG_API.clientVersion,
      },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    throw e;
  }
  return { conf, privateKey, addressV4, peerPublicKey,
    endpoint: endpoint || WG_FALLBACK_ENDPOINT, reserved,
    account: { id: String(data.id), token: String(data.token),
    apiVersion: WG_API.version } };
}
