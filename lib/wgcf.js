// Fresh Cloudflare WARP WireGuard account + AmneziaWG conf (MYWG/FPWG 1/2).
// Registration mirrors wgcf: POST /v0a5641/reg with X25519 key.
// Conf contains private key; sent only to requester, never logged.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import net from "node:net";

export const WG_API = {
  base: "https://api.cloudflareclient.com",
  version: "v0a5641",
  userAgent: "okhttp/3.12.1",
  clientVersion: "a-6.10-2158",
};
export const WG_REG_URL = `${WG_API.base}/${WG_API.version}/reg`;
export const WG_FALLBACK_ENDPOINT = "engage.cloudflareclient.com:2408";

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

/** Reserved bytes from client_id (base64, 3 bytes) — required for
 * WARP handshake in Shadowrocket/fresh endpoints. */
export function reservedFromClientId(clientId) {
  try {
    const b = Buffer.from(String(clientId || ""), "base64");
    return b.length >= 3 ? [b[0], b[1], b[2]] : null;
  } catch { return null; }
}

/** AmneziaWG junk params, randomised per issuance (Amnezia ranges).
 * WARP is a standard WG server, so S1/S2/H1-H4 must stay standard
 * (0/0/1/2/3/4) or handshake breaks; only junk train obfuscates. */
export function amneziaJunk(rand = randomBytes) {
  const r = (min, max) => min + (rand(2).readUInt16BE(0) % (max - min + 1));
  const jmin = r(40, 90);
  return { jc: r(4, 12), jmin, jmax: r(jmin + 50, 1000) };
}

export function buildWgConf({ privateKey, addressV4, peerPublicKey, reserved, endpoint, junk }) {
  if (!privateKey || net.isIP(String(addressV4 || "")) !== 4 || !peerPublicKey) {
    throw new Error("WARP registration returned invalid config");
  }
  const j = junk || amneziaJunk();
  const lines = [
    "[Interface]",
    `PrivateKey = ${privateKey}`,
    `Address = ${addressV4}/32`,
    "DNS = 1.1.1.1, 1.0.0.1",
    "MTU = 1280",
    `Jc = ${j.jc}`,
    `Jmin = ${j.jmin}`,
    `Jmax = ${j.jmax}`,
    "S1 = 0",
    "S2 = 0",
    "H1 = 1",
    "H2 = 2",
    "H3 = 3",
    "H4 = 4",
    "",
    "[Peer]",
    `PublicKey = ${peerPublicKey}`,
    "AllowedIPs = 0.0.0.0/0",
    `Endpoint = ${endpoint || WG_FALLBACK_ENDPOINT}`,
    "PersistentKeepalive = 25",
  ];
  if (reserved) lines.push(`Reserved = ${reserved.join(", ")}`);
  return lines.join("\n") + "\n";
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
  const conf = buildWgConf({
    privateKey, addressV4, peerPublicKey,
    reserved: reservedFromClientId(cfg?.client_id),
    endpoint,
  });
  return { conf, account: { id: String(data.id), token: String(data.token),
    apiVersion: WG_API.version } };
}
