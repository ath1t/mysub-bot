// Amnezia gateway API (direct), per amnezia-client + libagw source:
// POST http://gw.amnezia.org:80/v1/config with encrypted envelope
// {key_payload: RSA-PKCS1v15({aes_key,aes_iv,aes_salt}),
//  api_payload: AES-256-CBC(payload)}; response likewise encrypted
// with same AES key/IV, JSON {config: "<vpn://-encoded server
// config with $WIREGUARD_CLIENT_PRIVATE_KEY placeholder>"}.
// BLOCKER: gateway RSA public key is a CI secret in amnezia-client
// (PROD_AGW_PUBLIC_KEY_B64 env at build, not in source), so direct
// API only runs when AMNEZIA_GATEWAY_PUBLIC_KEY_PEM is set in env.
// Otherwise caller falls back to renamed stored key. Key material
// (api_key, client private key) never logged.
import { randomBytes, publicEncrypt, createCipheriv,
  createDecipheriv, constants } from "node:crypto";
import { parseAmneziaKey, decodeAmneziaKey, encodeAmneziaKey }
  from "./amnezia.js";
import { generateWgKeypair } from "./wgcf.js";

export const GATEWAY_ENDPOINT = "http://gw.amnezia.org:80/";

export function gatewayConfigured(env) {
  return Boolean(env?.AMNEZIA_GATEWAY_PUBLIC_KEY_PEM?.includes("PUBLIC KEY"));
}

export function buildEnvelope(payloadObj, publicKeyPem, rand = randomBytes) {
  const key = rand(32), iv = rand(32), salt = rand(8);
  const keysJson = JSON.stringify({
    aes_key: key.toString("base64"),
    aes_iv: iv.toString("base64"),
    aes_salt: salt.toString("base64"),
  });
  const encKeys = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(keysJson));
  const cipher = createCipheriv("aes-256-cbc", key, iv.subarray(0, 16));
  const ct = Buffer.concat([cipher.update(JSON.stringify(payloadObj)),
    cipher.final()]);
  return { key, iv, body: JSON.stringify({
    key_payload: encKeys.toString("base64"),
    api_payload: ct.toString("base64") }) };
}

export function decryptGatewayResponse(bodyText, key, iv) {
  const obj = JSON.parse(bodyText);
  const ct = Buffer.from(obj.api_payload || obj.payload || "", "base64");
  if (!ct.length) throw new Error("empty gateway payload");
  const d = createDecipheriv("aes-256-cbc", key, iv.subarray(0, 16));
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString());
}

/** Fresh AWG config vpn:// named `name`, or null (fallback).
 * Mockable via fetchImpl; never throws, never logs secrets. */
export async function fetchAmneziaGatewayKey(env, storedLink, name,
    fetchImpl = fetch) {
  try {
    if (!gatewayConfigured(env)) return null;
    const stored = parseAmneziaKey(storedLink);
    if (!stored) return null;
    const kp = generateWgKeypair();
    const payload = {
      os_version: "ios", app_version: "5.1", cli_name: "AmneziaVPN",
      app_language: "en",
      installation_uuid: env.AMNEZIA_INSTALLATION_UUID ||
        "00000000-0000-4000-8000-000000000001",
      user_country_code: stored.api_config.user_country_code || "mm",
      service_type: stored.api_config.service_type || "amnezia-free",
      service_protocol: stored.api_config.service_protocol || "awg",
      public_key: kp.publicKey,
      auth_data: stored.auth_data,
    };
    const { key, iv, body } = buildEnvelope(payload,
      env.AMNEZIA_GATEWAY_PUBLIC_KEY_PEM);
    const res = await fetchImpl(`${GATEWAY_ENDPOINT}v1/config`, {
      method: "POST", headers: { "content-type": "application/json" },
      body, signal: AbortSignal.timeout(12000) });
    if (!res.ok) return null;
    const resp = decryptGatewayResponse(await res.text(), key, iv);
    const cfg = decodeAmneziaKey(
      String(resp.config || "").startsWith("vpn://")
        ? resp.config : `vpn://${resp.config}`);
    if (!cfg?.containers?.length) return null;
    const text = JSON.stringify(cfg)
      .split("$WIREGUARD_CLIENT_PRIVATE_KEY").join(kp.privateKey);
    const out = JSON.parse(text);
    out.name = String(name); out.description = String(name);
    const link = encodeAmneziaKey(out);
    return link.length <= 3500 ? link : null;
  } catch { return null; }
}
