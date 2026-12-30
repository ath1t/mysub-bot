// Thio's own Amnezia Free vpn:// key, renamed per issuance
// (MYWGxx / FPWGxx). The key is a subscription credential
// (api_config + auth_data.api_key), NOT a tunnel conf: the
// Amnezia app exchanges it with Amnezia's gateway for a real
// AWG server config. Stored ONLY as AES-256-GCM ciphertext in
// Redis (same REGISTRY_ENCRYPTION_KEY as the registry), set by
// the admin via /setamnezia, never logged, never plaintext.
// Renaming changes name/description only — same api_key inside
// every generated block, so bot delete/ban/expiry cannot revoke
// Amnezia access; /clearamnezia + Amnezia-side rotation can.
import { deflateSync, inflateSync } from "node:zlib";
import { encryptSecret, decryptSecret, redis, registryConfigured,
  encryptionConfigured } from "./admin.js";

export const AMNEZIA_REDIS_KEY = "mysub:amnezia:key";
const MAX_LINK = 3500; // must fit a copy block / Telegram message

const isPlainObject = (v) => Boolean(v) && typeof v === "object" &&
  !Array.isArray(v);

/** Decode a vpn:// qCompress link to its JSON object, or null.
 * Never throws, never logs the input (it carries a credential). */
export function decodeAmneziaKey(link) {
  try {
    const s = String(link || "").trim();
    if (!s.startsWith("vpn://") || s.length > MAX_LINK) return null;
    const body = s.slice("vpn://".length);
    if (!/^[A-Za-z0-9_-]+={0,2}$/.test(body)) return null;
    const bytes = Buffer.from(body, "base64url");
    if (bytes.length < 5) return null;
    const declared = bytes.readUInt32BE(0);
    if (declared < 2 || declared > 65536) return null;
    const json = inflateSync(bytes.subarray(4), { maxOutputLength: 65536 });
    if (json.length !== declared) return null;
    const obj = JSON.parse(json.toString("utf8"));
    return isPlainObject(obj) ? obj : null;
  } catch { return null; }
}

/** Validate an Amnezia API key structure (api_config + auth_data
 * with a non-empty api_key). Returns the decoded object or null.
 * Values are never logged or echoed. */
export function parseAmneziaKey(link) {
  const obj = decodeAmneziaKey(link);
  if (!obj) return null;
  if (!isPlainObject(obj.api_config) || !isPlainObject(obj.auth_data)) return null;
  if (typeof obj.auth_data.api_key !== "string" ||
      !obj.auth_data.api_key.trim() ||
      obj.auth_data.api_key.length > 2048) return null;
  return obj;
}

export function encodeAmneziaKey(obj) {
  const json = Buffer.from(JSON.stringify(obj), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return "vpn://" + Buffer.concat([head, deflateSync(json, { level: 9 })])
    .toString("base64url").replace(/=+$/, "");
}

/** Same key, renamed: name + description = issuance name.
 * Everything else (api_config, auth_data, config_version, …)
 * preserved verbatim. Null if the stored key no longer parses. */
export function renameAmneziaKey(link, name) {
  const obj = parseAmneziaKey(link);
  if (!obj || !name) return null;
  obj.name = String(name);
  obj.description = String(name);
  const out = encodeAmneziaKey(obj);
  return out.length <= MAX_LINK ? out : null;
}

/** Store the admin's Amnezia key encrypted. {ok} | {ok:false,reason}
 * reason: "invalid" | "unconfigured" (registry/encryption unset)
 * | "unavailable" (Redis down). Input never logged/echoed. */
export async function setAmneziaKey(env, link, fetchImpl = fetch) {
  if (!parseAmneziaKey(link)) return { ok: false, reason: "invalid" };
  if (!registryConfigured(env) || !encryptionConfigured(env))
    return { ok: false, reason: "unconfigured" };
  const enc = encryptSecret(env, String(link).trim());
  if (!enc) return { ok: false, reason: "unconfigured" };
  const out = await redis(env, [["SET", AMNEZIA_REDIS_KEY, enc]], fetchImpl);
  return out ? { ok: true } : { ok: false, reason: "unavailable" };
}

/** Decrypted stored key, or null if unset/undecryptable/invalid. */
export async function getAmneziaKey(env, fetchImpl = fetch) {
  if (!registryConfigured(env)) return null;
  const out = await redis(env, [["GET", AMNEZIA_REDIS_KEY]], fetchImpl);
  if (!out?.[0]) return null;
  const plain = decryptSecret(env, out[0]);
  return plain && parseAmneziaKey(plain) ? plain : null;
}

export async function clearAmneziaKey(env, fetchImpl = fetch) {
  if (!registryConfigured(env)) return false;
  const out = await redis(env, [["DEL", AMNEZIA_REDIS_KEY]], fetchImpl);
  return out !== null;
}
