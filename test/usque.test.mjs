import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  generateMasqueKeypair, masqueRegistrationPayload, enrollPayload,
  buildUsqueConfig, generateUsqueConfig, MASQUE_REG_URL,
} from "../lib/usque.js";
import { _resetCooldowns } from "../lib/wgcf.js";
import { handleUpdate, route, mainMenu } from "../lib/bot.js";

const pinPem = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .publicKey.export({ type: "spki", format: "pem" });

const REG = { id: "device-uuid", token: "secret-token", config: {} };
const ENROLLED = {
  id: "device-uuid",
  config: {
    interface: { addresses: { v4: "172.16.0.2", v6: "2606:4700:110:8f85::1" } },
    peers: [{
      public_key: pinPem,
      endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" },
    }],
  },
};

beforeEach(() => _resetCooldowns());

test("keypair formats: SEC1 private 121B, SPKI public 91B", () => {
  const { privateKey, publicKey } = generateMasqueKeypair();
  assert.equal(Buffer.from(privateKey, "base64").length, 121);
  assert.equal(Buffer.from(publicKey, "base64").length, 91);
  assert.ok(publicKey.startsWith("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE"));
});

test("payloads mirror usque", () => {
  const p = masqueRegistrationPayload(new Date("2026-12-30T00:00:00Z"));
  assert.equal(Buffer.from(p.key, "base64").length, 32);
  assert.match(p.serial_number, /^[0-9a-f]{16}$/);
  assert.equal(p.tos, "2026-12-30T00:00:00.000+00:00");
  assert.equal(p.key_type, "curve25519");
  assert.equal(p.tunnel_type, "wireguard");
  assert.deepEqual(enrollPayload("PUB"), { key: "PUB", key_type: "secp256r1", tunnel_type: "masque" });
});

test("build config: exactly 10 fields, endpoints parsed, no license", () => {
  const cfg = buildUsqueConfig({ privateKey: "PRIV", id: "device-uuid", accessToken: "secret-token", data: ENROLLED });
  assert.deepEqual(Object.keys(cfg), ["private_key", "endpoint_v4", "endpoint_v6", "endpoint_h2_v4",
    "endpoint_h2_v6", "endpoint_pub_key", "id", "access_token", "ipv4", "ipv6"]);
  assert.equal(cfg.endpoint_v4, "162.159.198.1");
  assert.equal(cfg.endpoint_v6, "2606:4700:103::");
  assert.equal(cfg.endpoint_h2_v4, "162.159.198.2");
  assert.ok(!("license" in cfg));
});

test("build config rejects bad pin / addresses, defaults bad endpoints", () => {
  const badPin = structuredClone(ENROLLED);
  badPin.config.peers[0].public_key = "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=";
  assert.throws(() => buildUsqueConfig({ privateKey: "P", id: "i", accessToken: "t", data: badPin }));
  const badEp = structuredClone(ENROLLED);
  badEp.config.peers[0].endpoint = { v4: "evil:0", v6: "[nope]:0" };
  const cfg = buildUsqueConfig({ privateKey: "P", id: "i", accessToken: "t", data: badEp });
  assert.equal(cfg.endpoint_v4, "162.159.198.1");
  assert.equal(cfg.endpoint_v6, "2606:4700:103::");
});

test("generate: POST then PATCH, private key never to Cloudflare, token only in PATCH auth", async () => {
  const calls = [];
  const fake = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: JSON.parse(opts.body) });
    return opts.method === "POST"
      ? { ok: true, status: 200, json: async () => REG }
      : { ok: true, status: 200, json: async () => ENROLLED };
  };
  const cfg = JSON.parse(await generateUsqueConfig(fake));
  assert.equal(calls[0].url, MASQUE_REG_URL);
  assert.equal(calls[1].url, `${MASQUE_REG_URL}/device-uuid`);
  assert.equal(calls[1].headers.Authorization, "Bearer secret-token");
  assert.equal(calls[1].body.key_type, "secp256r1");
  assert.equal(calls[1].body.tunnel_type, "masque");
  assert.ok(!JSON.stringify(calls).includes(cfg.private_key));
  assert.ok(!JSON.stringify(calls[0]).includes("secret-token"));
  assert.equal(cfg.access_token, "secret-token");
  const fail = async () => ({ ok: false, status: 429, json: async () => ({}) });
  await assert.rejects(() => generateUsqueConfig(fail), /429/);
});

const WG_REG = { id: "wg-device", token: "wg-token", config: {
  interface: { addresses: { v4: "172.16.0.2", v6: "2606:4700:110:8f85::2" } },
  peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=",
    endpoint: { host: "engage.cloudflareclient.com:2408" } }],
} };
function fakeAll({ failMasque = false, failWarp = false } = {}) {
  const calls = [];
  const fake = async (url, opts = {}) => {
    if (url.includes("api.cloudflareclient.com")) {
      const isMasque = url.includes("v0a4471");
      calls.push({ kind: "cloudflare", method: opts.method, isMasque });
      if ((isMasque && failMasque) || (!isMasque && failWarp))
        return { ok: false, status: 429, json: async () => ({}) };
      if (!isMasque) return { ok: true, status: 200, json: async () => WG_REG };
      return opts.method === "POST"
        ? { ok: true, status: 200, json: async () => REG }
        : { ok: true, status: 200, json: async () => ENROLLED };
    }
    if (url.endsWith("/sendDocument")) {
      const f = opts.body.get("document");
      calls.push({ kind: "document", filename: f.name, caption: opts.body.get("caption"),
        content: await f.text() });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    calls.push({ kind: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  return { calls, fake };
}
const env = { BOT_TOKEN: "TEST", ADMIN_IDS: "42,43" };
const codeMsgs = (calls) => calls.filter((c) => c.kind === "sendMessage" && c.body.text.includes("<pre>"))
  .map((c) => ({ caption: c.body.text.split("\n<pre>")[0],
    content: c.body.text.match(/<pre>([\s\S]*)<\/pre>/)[1]
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") + "\n",
    len: c.body.text.length }));

test("/mywg private: conf code text + Hiddify document file; group refused no CF call; admin unlimited", async () => {
  const { calls, fake } = fakeAll();
  const priv = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/mywg" } };
  assert.equal(await handleUpdate(priv, env, fake), true);
  const fileDocs = calls.filter((c) => c.kind === "document");
  assert.equal(fileDocs.length, 1);
  assert.equal(fileDocs[0].filename, "MYWG Hiddify.json");
  const docs = codeMsgs(calls);
  assert.equal(docs.length, 4);
  for (const d of docs) assert.ok(d.len < 4096, `message ${d.len} chars`);
  assert.match(docs[0].caption, /1\/5 MYWG conf/);
  assert.match(fileDocs[0].caption, /5\/5 MYWG Hiddify file/);
  assert.match(docs[1].caption, /2\/5 MYWG Shadowrocket/);
  assert.match(docs[1].content, /^wg:\/\/162\.159\.192\.1:2408\?/);
  assert.match(docs[2].caption, /3\/5 .* AmneziaWG/);
  assert.match(docs[3].caption, /4\/5 MYWG Hiddify/);
  // paste block: subscription text, profile-title name + masque link
  const pasteLines = docs[3].content.trim().split("\n");
  assert.equal(pasteLines.length, 2);
  assert.equal(Buffer.from(pasteLines[0].split("base64:")[1], "base64").toString(), "MYWG Hiddify");
  const link = new URL(pasteLines[1]);
  assert.equal(link.protocol, "masque:");
  assert.equal(decodeURIComponent(link.hash.slice(1)), "MYWG Hiddify");
  assert.ok(link.searchParams.get("key"));
  assert.ok(!link.searchParams.get("peer").includes("BEGIN"), "peer DER not PEM");
  assert.equal(link.searchParams.get("addr"), "172.16.0.2");
  assert.equal(link.searchParams.get("endpoint"), "162.159.198.1:443");
  assert.equal(link.searchParams.get("cfdef"), "162.159.198.2:443");
  assert.equal(link.searchParams.get("transport"), "auto");
  assert.equal(link.searchParams.get("scanner"), "1");
  // MYWG Hiddify file = original imported shape: masque outbound +
  // profile-title header, scanner on. Paste variants failed on 5.9.15.
  assert.ok(!fileDocs[0].content.includes("secret-token"));
  assert.match(fileDocs[0].content, /^#profile-title: base64:/);
  const hid = JSON.parse(fileDocs[0].content.split("\n").slice(2).join("\n"));
  assert.equal(hid.outbounds.length, 1);
  const ep = hid.outbounds[0];
  assert.equal(ep.type, "masque");
  assert.equal(ep.tag, "MYWG Hiddify");
  assert.equal(ep.vhttp, "auto");
  assert.equal(ep.scanner.enabled, true);
  assert.equal(ep.device.id, "device-uuid");
  assert.equal(Buffer.from(ep.device.private_key, "base64").length, 121);
  assert.equal(ep.device.ipv4, "172.16.0.2");
  assert.equal(ep.device.endpoint_v4, "162.159.198.1:443");
  assert.equal(ep.device.endpoint_h2_v4, "162.159.198.2:443");
  assert.equal(hid.route.final, "MYWG Hiddify");
  assert.match(docs[0].caption, /PRIVATE KEY/);
  assert.match(docs[0].content, /^\[Interface\]/);
  assert.match(docs[0].content, /\[Interface\]/);
  assert.match(docs[0].content, /Endpoint = engage\.cloudflareclient\.com:2408/);
  // admin unlimited: /cfwg immediately after generates again, no cooldown
  const wgcfMsg = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/cfwg" } };
  await handleUpdate(wgcfMsg, env, fake);
  assert.match(calls.at(-1).body.text, /<pre>/);
  // group refused
  _resetCooldowns();
  const before = calls.filter((c) => c.kind === "cloudflare").length;
  const group = { message: { chat: { id: -100, type: "supergroup" }, from: { id: 43 }, text: "/mywg" } };
  assert.equal(await handleUpdate(group, env, fake), true);
  assert.equal(calls.filter((c) => c.kind === "cloudflare").length, before);
  assert.match(calls.at(-1).body.text, /private chat/);
});

test("help + menu mention MYWG conf + MYWG Hiddify, aliases kept", async () => {
  assert.match((await route("/help")).text, /\/mywg — conf \+ Hiddify paste \+ file/);
  const buttons = mainMenu().inline_keyboard.flat();
  assert.ok(buttons.some((b) => b.callback_data === "mywg" && /MYWG/.test(b.text)));
  assert.match((await route("/masque")).text, /private chat/);
  assert.match((await route("/usque")).text, /private chat/);
});

test("/mywg partial failure: sends successful config text + error note, admin unlimited retry", async () => {
  for (const opts of [{ failWarp: true }, { failMasque: true }]) {
    _resetCooldowns();
    const { calls, fake } = fakeAll(opts);
    const priv = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/mywg" } };
    assert.equal(await handleUpdate(priv, env, fake), true);
    const docs = codeMsgs(calls);
    const fileDocs = calls.filter((c) => c.kind === "document");
    if (opts.failWarp) { assert.equal(docs.length, 1); assert.equal(fileDocs.length, 1); }
    else { assert.equal(docs.length, 3); assert.equal(fileDocs.length, 0); }
    assert.match(calls.at(-1).body.text, /couldn't be generated\/sent/);
    // admin unlimited: immediate retry generates again
    const cf = calls.filter((c) => c.kind === "cloudflare").length;
    await handleUpdate(priv, env, fake);
    assert.ok(calls.filter((c) => c.kind === "cloudflare").length > cf);
  }
  // both fail: single clear error, no documents
  _resetCooldowns();
  const { calls, fake } = fakeAll({ failMasque: true, failWarp: true });
  const priv = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/mywg" } };
  assert.equal(await handleUpdate(priv, env, fake), true);
  assert.equal(calls.filter((c) => c.kind === "document").length, 0);
  assert.match(calls.at(-1).body.text, /generation failed/);
});
