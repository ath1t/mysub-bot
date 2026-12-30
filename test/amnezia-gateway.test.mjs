import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, privateDecrypt, createCipheriv,
  createDecipheriv, constants } from "node:crypto";
import { fetchAmneziaGatewayKey, gatewayConfigured }
  from "../lib/amnezia-gateway.js";
import { encodeAmneziaKey, decodeAmneziaKey } from "../lib/amnezia.js";

const stored = encodeAmneziaKey({ name: "Amnezia Free",
  config_version: 2,
  api_config: { service_type: "amnezia-free", service_protocol: "awg",
    user_country_code: "ru" },
  auth_data: { api_key: "test-secret" } });

test("gateway unconfigured -> null fallback", async () => {
  assert.equal(gatewayConfigured({}), false);
  assert.equal(await fetchAmneziaGatewayKey({}, stored, "MYWG01AA",
    async () => { throw new Error("must not fetch"); }), null);
});

test("mock gateway: envelope decrypts, config named, privkey injected",
  async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa",
      { modulusLength: 2048 });
    const pem = publicKey.export({ type: "spki", format: "pem" });
    const fetchImpl = async (url, opts) => {
      assert.match(url, /gw\.amnezia\.org:80\/v1\/config$/);
      const body = JSON.parse(opts.body);
      const keys = JSON.parse(privateDecrypt(
        { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
        Buffer.from(body.key_payload, "base64")).toString());
      const key = Buffer.from(keys.aes_key, "base64");
      const iv = Buffer.from(keys.aes_iv, "base64");
      assert.equal(key.length, 32); assert.equal(iv.length, 32);
      const d = createDecipheriv("aes-256-cbc", key, iv.subarray(0, 16));
      const payload = JSON.parse(Buffer.concat([
        d.update(Buffer.from(body.api_payload, "base64")), d.final()])
        .toString());
      assert.equal(payload.service_type, "amnezia-free");
      assert.equal(payload.service_protocol, "awg");
      assert.equal(payload.auth_data.api_key, "test-secret");
      assert.ok(payload.public_key);
      const cfg = encodeAmneziaKey({ name: "srv", containers: [{
        container: "amnezia-awg",
        awg: { last_config: JSON.stringify(
          { client_priv_key: "$WIREGUARD_CLIENT_PRIVATE_KEY" }) } }] });
      const c = createCipheriv("aes-256-cbc", key, iv.subarray(0, 16));
      const ct = Buffer.concat([c.update(JSON.stringify(
        { config: cfg })), c.final()]);
      return { ok: true, text: async () => JSON.stringify(
        { api_payload: ct.toString("base64") }) };
    };
    const out = await fetchAmneziaGatewayKey(
      { AMNEZIA_GATEWAY_PUBLIC_KEY_PEM: pem }, stored, "MYWG01AA",
      fetchImpl);
    const obj = decodeAmneziaKey(out);
    assert.equal(obj.name, "MYWG01AA");
    const last = JSON.parse(obj.containers[0].awg.last_config);
    assert.ok(last.client_priv_key &&
      !last.client_priv_key.includes("$WIREGUARD"));
  });

test("gateway failure -> null fallback, no throw", async () => {
  const { publicKey } = generateKeyPairSync("rsa",
    { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" });
  assert.equal(await fetchAmneziaGatewayKey(
    { AMNEZIA_GATEWAY_PUBLIC_KEY_PEM: pem }, stored, "MYWG01AA",
    async () => ({ ok: false, text: async () => "" })), null);
});
