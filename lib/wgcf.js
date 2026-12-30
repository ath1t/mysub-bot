// Fresh Cloudflare WARP WireGuard account + AmneziaWG conf (MYWG/FPWG 1/2).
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

/** NOTE: Amnezia app parser rejects [Peer] Reserved (unknown key,
 * Thio 2026-12-30) and AWG has no reserved-bytes field: I1-I5 are
 * pre-handshake signature packets, cannot set WG bytes 1-3. Omit it;
 * WARP may handshake without, Hiddify MASQUE remains proven path. */

/** AmneziaWG junk params, randomised per issuance (Amnezia ranges).
 * WARP is a standard WG server, so S1/S2/H1-H4 must stay standard
 * (0/0/1/2/3/4) or handshake breaks; only junk train obfuscates. */
export function amneziaJunk(rand = randomBytes) {
  const r = (min, max) => min + (rand(2).readUInt16BE(0) % (max - min + 1));
  const jmin = r(40, 90);
  return { jc: r(4, 12), jmin, jmax: r(jmin + 50, 1000) };
}

export function buildWgConf({ privateKey, addressV4, peerPublicKey, endpoint, junk }) {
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
  return lines.join("\n") + "\n";
}

/** AmneziaVPN app paste import expects a vpn:// key, NOT raw conf
 * text (raw conf paste failed on Thio's iPhone 2026-12-30 while the
 * same conf worked in Shadowrocket/Hiddify; AmneziaWG app wants a
 * .conf file). Wire format: vpn:// + base64url-no-pad(
 * qCompress(JSON) ), qCompress = 4-byte BE uncompressed length +
 * zlib. JSON: containers[0].awg {config, last_config (JSON string
 * of flat conf fields + config), Jc/Jmin/Jmax mirrored}, plus
 * defaultContainer/description/hostName/dns1/dns2. */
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
  const host = m ? m[1] : endpoint;
  const port = m ? Number(m[2]) : 2408;
  const dns = (entries.DNS || "1.1.1.1").split(",").map((s) => s.trim()).filter(Boolean);
  const awg = {
    config: conf,
    isThirdPartyConfig: true,
    last_config: JSON.stringify({ ...entries, config: conf }),
  };
  for (const k of ["Jc", "Jmin", "Jmax"]) if (entries[k]) awg[k] = entries[k];
  // Amnezia's own config_key names, mirrored for clients that read
  // obfuscation params off the container instead of the conf text.
  const mirror = { junkPacketCount: "Jc", junkPacketMinSize: "Jmin",
    junkPacketMaxSize: "Jmax", initPacketJunkSize: "S1",
    responsePacketJunkSize: "S2", initPacketMagicHeader: "H1",
    responsePacketMagicHeader: "H2", underloadPacketMagicHeader: "H3",
    transportPacketMagicHeader: "H4" };
  for (const [k, src] of Object.entries(mirror))
    if (entries[src] !== undefined) awg[k] = entries[src];
  const json = Buffer.from(JSON.stringify({
    containers: [{ container: "amneziawg", awg }],
    defaultContainer: "amneziawg",
    description: name || "AmneziaWG",
    hostName: host,
    port,
    dns1: dns[0] || "1.1.1.1",
    dns2: dns[1] || "",
    nameOverriddenByUser: Boolean(name),
  }), "utf8");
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
  const conf = buildWgConf({ privateKey, addressV4, peerPublicKey, endpoint });
  return { conf, account: { id: String(data.id), token: String(data.token),
    apiVersion: WG_API.version } };
}
