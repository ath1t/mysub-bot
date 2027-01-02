// usque-style Cloudflare WARP MASQUE registration + config generation.
// Fresh account per request. Config contains private key + access token;
// sent only to requesting user by caller, never logged or stored.
// Flow mirrors Diniboy1123/usque + GeorgeXie2333/usque-app registration:
// POST /reg (wireguard placeholder) then PATCH /reg/{id} enroll ECDSA
// P-256 key with tunnel_type masque.

import { generateKeyPairSync, randomBytes, createPublicKey } from "node:crypto";
import net from "node:net";
import { parseHostPort, strictPort } from "./hostport.js";

export const MASQUE_API = {
  base: "https://api.cloudflareclient.com",
  version: "v0a4471",
  userAgent: "WARP for Android",
  clientVersion: "a-6.35-4471",
};
export const MASQUE_REG_URL = `${MASQUE_API.base}/${MASQUE_API.version}/reg`;

const DEFAULT_ENDPOINT_V4 = "162.159.198.1";
const DEFAULT_ENDPOINT_V6 = "2606:4700:103::";
const DEFAULT_H2_V4 = "162.159.198.2";

/** ECDSA P-256 keypair: private SEC1 DER b64 (config), public SPKI DER b64 (enroll). */
export function generateMasqueKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKey: privateKey.export({ type: "sec1", format: "der" }).toString("base64"),
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

function tosTimestamp(now = new Date()) {
  return now.toISOString().replace(/\.\d{3}Z$/, ".000+00:00");
}

export function masqueRegistrationPayload(now = new Date(), rand = randomBytes) {
  return {
    key: rand(32).toString("base64"), // throwaway wireguard placeholder
    install_id: "",
    fcm_token: "",
    tos: tosTimestamp(now),
    model: "PC",
    serial_number: rand(8).toString("hex"),
    os_version: "",
    key_type: "curve25519",
    tunnel_type: "wireguard",
    locale: "en_US",
  };
}

export function enrollPayload(publicKey) {
  return { key: publicKey, key_type: "secp256r1", tunnel_type: "masque" };
}

function stripAddr(addr) {
  return String(addr || "").split("/")[0].trim();
}

function parseEndpoint(raw, fallback, family) {
  let s = String(raw || "").trim();
  if (s.startsWith("[")) s = s.slice(1, s.indexOf("]"));
  else if (family === 4) s = s.split(":")[0];
  else if (s.endsWith(":0")) s = s.slice(0, -2);
  return net.isIP(s) === family ? s : fallback;
}

/** Validate PATCH response + build usque config object (10 fields). */
export function buildUsqueConfig({ privateKey, id, accessToken, data }) {
  const cfg = data?.config;
  const ipv4 = stripAddr(cfg?.interface?.addresses?.v4);
  const ipv6 = stripAddr(cfg?.interface?.addresses?.v6);
  const peer = cfg?.peers?.[0];
  const pin = peer?.public_key;
  if (net.isIP(ipv4) !== 4 || net.isIP(ipv6) !== 6) {
    throw new Error("MASQUE enrollment returned invalid addresses");
  }
  if (!id || !accessToken) throw new Error("MASQUE enrollment missing id/token");
  // Endpoint pin must be a PEM P-256 SPKI key.
  let pinKey;
  try { pinKey = createPublicKey(pin); } catch { throw new Error("MASQUE enrollment returned invalid endpoint key"); }
  if (pinKey.asymmetricKeyType !== "ec" ||
      pinKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("MASQUE enrollment returned invalid endpoint key");
  }
  return {
    private_key: privateKey,
    endpoint_v4: parseEndpoint(peer?.endpoint?.v4, DEFAULT_ENDPOINT_V4, 4),
    endpoint_v6: parseEndpoint(peer?.endpoint?.v6, DEFAULT_ENDPOINT_V6, 6),
    endpoint_h2_v4: DEFAULT_H2_V4,
    endpoint_h2_v6: "",
    endpoint_pub_key: pin.endsWith("\n") ? pin : pin + "\n",
    id,
    access_token: accessToken,
    ipv4,
    ipv6,
  };
}

/** Custom endpoint, applied exactly as entered (host:port — IPv4,
 * hostname or [IPv6]) or not at all (P1e). An invalid custom value
 * throws instead of being silently mangled/dropped, so the caller
 * can refuse delivery and tell the admin to fix the server editor.
 * Only validated when it will actually be used (Freeport edges win
 * verbatim for FPWG). Custom host:port also wins over portOverride:
 * "as entered" means the entered port is the port used. */
function customEndpoint(server, needed) {
  if (!needed || server.endpointMode !== "custom") return null;
  const parsed = parseHostPort(server.customEndpoint);
  if (!parsed) throw new Error(
    "invalid custom endpoint in server editor — fix it (host:port) and regenerate");
  return parsed.endpoint;
}
function masquePort(server, needed) {
  if (!needed || server.portOverride == null) return 443;
  const port = strictPort(server.portOverride);
  if (!port) throw new Error(
    "invalid port override in server editor — fix it (1-65535) and regenerate");
  return port;
}

/**
 * Hiddify MASQUE config file from same enrolled device.
 * Delivery evidence (Thio, Hiddify 5.9.15 iOS): the original document
 * file with this exact shape IMPORTED and reached connect stage
 * (failed only dialing pinned 162.159.198.2:443, scanner was off).
 * Every Telegram copy-paste variant failed in SingboxParser: outbound
 * JSON and warp-endpoint JSON both "expected a json object or an
 * array of outbound objects, got string", masque:// link "unknown
 * outbound type:" empty. So: file import works, paste JSON doesn't —
 * caller sends this as a document, not a code block.
 * Scanner on (ISP refuses pinned endpoint), vhttp auto H3+H2.
 * Access token dropped — no Hiddify field. Requires v5.5.5+.
 */
export function buildHiddifyMasqueConfig(config, name = "MYWG Hiddify", server = {}) {
  const fp = server.freeport || null; // Freeport edges, verbatim
  const custom = customEndpoint(server, !fp?.h3 || !fp?.h2);
  const port = masquePort(server, !custom && (!fp?.h3 || !fp?.h2));
  const endpointV6 = config.endpoint_v6.endsWith("::")
    ? config.endpoint_v6 + "1" : config.endpoint_v6;
  const body = {
    outbounds: [{
      type: "masque", tag: name, vhttp: server.vhttp || "auto",
      device: {
        private_key: config.private_key,
        endpoint_public_key: config.endpoint_pub_key,
        ipv4: config.ipv4,
        ipv6: config.ipv6,
        endpoint_v4: fp?.h3 ? `${fp.h3.addr}:${fp.h3.port}` : custom || `${config.endpoint_v4}:${port}`,
        endpoint_v6: `[${endpointV6}]:443`,
        endpoint_h2_v4: fp?.h2 ? `${fp.h2.addr}:${fp.h2.port}` : custom || `${config.endpoint_h2_v4}:${port}`,
        endpoint_h2_v6: config.endpoint_h2_v6
          ? `[${config.endpoint_h2_v6}]:443` : "[2606:4700:103::2]:443",
        id: config.id,
      },
      scanner: { enabled: server.scanner !== false },
    }],
    route: { final: name },
  };
  // Name headers: 5.9.15 local file import ignored plain title in
  // Thio's test; documented base64 title + content-disposition
  // filename are the other name sources in ProfileParser hierarchy.
  const title64 = Buffer.from(name, "utf8").toString("base64");
  return `#profile-title: base64:${title64}\n` +
    `#content-disposition: attachment; filename="${name}.json"\n` +
    JSON.stringify(body, null, 2) + "\n";
}

/**
 * Hiddify paste block: subscription text, NOT JSON. Docs checked
 * against 5.9.15: clipboard content may be share links with
 * #profile-title header in first 10 lines (name hierarchy #2);
 * masque:// canonical ray2sing form. Peer key as DER base64 (PEM
 * in previous link likely broke device parse -> empty type).
 */
export function buildHiddifyPaste(config, name = "MYWG Hiddify", server = {}) {
  const fp = server.freeport || null;
  const custom = customEndpoint(server, !fp?.h3 || !fp?.h2);
  const port = masquePort(server, !custom && (!fp?.h3 || !fp?.h2));
  const ep6 = config.endpoint_v6.endsWith("::") ? config.endpoint_v6 + "1" : config.endpoint_v6;
  let peer = config.endpoint_pub_key;
  try { peer = createPublicKey(peer).export({type:"spki",format:"der"}).toString("base64"); } catch {}
  const q = new URLSearchParams({
    key: config.private_key, peer, addr: config.ipv4, addr6: config.ipv6,
    endpoint: fp?.h3 ? `${fp.h3.addr}:${fp.h3.port}` : custom || `${config.endpoint_v4}:${port}`,
    endpoint6: `[${ep6}]:443`,
    cfdef: fp?.h2 ? `${fp.h2.addr}:${fp.h2.port}` : custom || `${config.endpoint_h2_v4}:${port}`,
    transport: server.vhttp || "auto",
    scanner: server.scanner === false ? "0" : "1",
    sni: "consumer-masque.cloudflareclient.com", mtu: "1280",
  });
  const title64 = Buffer.from(name, "utf8").toString("base64");
  return `#profile-title: base64:${title64}\n` +
    `masque://${encodeURIComponent(config.id)}?${q}#${encodeURIComponent(name)}\n`;
}

/**
 * Register fresh WARP account, enroll MASQUE key, return config JSON string.
 * Throws generic Error on failure; callers must not log the result.
 */
export async function generateUsqueAccount(fetchImpl = fetch) {
  const { privateKey, publicKey } = generateMasqueKeypair();
  const headers = {
    "User-Agent": MASQUE_API.userAgent,
    "CF-Client-Version": MASQUE_API.clientVersion,
    "Content-Type": "application/json; charset=UTF-8",
    Connection: "Keep-Alive",
  };
  const reg = await fetchImpl(MASQUE_REG_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(masqueRegistrationPayload()),
    signal: AbortSignal.timeout(10_000),
  });
  if (!reg.ok) throw new Error(`WARP registration failed (${reg.status})`);
  const regData = await reg.json();
  if (!regData?.id || !regData?.token) throw new Error("WARP registration missing id/token");

  const regUrl = `${MASQUE_REG_URL}/${encodeURIComponent(regData.id)}`;
  const cleanup = () => fetchImpl(regUrl, {
    method: "DELETE",
    headers: { ...headers, Authorization: `Bearer ${regData.token}` },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);

  try {
    const enroll = await fetchImpl(regUrl, {
      method: "PATCH",
      headers: { ...headers, Authorization: `Bearer ${regData.token}` },
      body: JSON.stringify(enrollPayload(publicKey)),
      signal: AbortSignal.timeout(10_000),
    });
    if (!enroll.ok) throw new Error(`MASQUE enrollment failed (${enroll.status})`);
    const data = await enroll.json();
    const config = buildUsqueConfig({
      privateKey, id: data?.id || regData.id, accessToken: regData.token, data,
    });
    return { config: JSON.stringify(config, null, 2) + "\n",
      account: { id: String(config.id), token: String(regData.token),
        apiVersion: MASQUE_API.version } };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

export async function generateUsqueConfig(fetchImpl = fetch) {
  return (await generateUsqueAccount(fetchImpl)).config;
}
