import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  generateMasqueKeypair, masqueRegistrationPayload, enrollPayload,
  buildUsqueConfig, generateUsqueConfig, MASQUE_REG_URL,
} from "../lib/usque.js";
import { _resetCooldowns } from "../lib/ratelimit.js";
import { handleUpdate, handleUsque, route, mainMenu, helpMessage } from "../lib/bot.js";
import { getSubscription } from "../lib/admin.js";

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
  client_id: Buffer.from([1, 2, 3]).toString("base64"),
  interface: { addresses: { v4: "172.16.0.2", v6: "2606:4700:110:8f85::2" } },
  peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=",
    endpoint: { host: "engage.cloudflareclient.com:2408" } }],
} };
function fakeAll({ failMasque = false, failWg = false } = {}) {
  const calls = [];
  const fake = async (url, opts = {}) => {
    if (url.includes("api.cloudflareclient.com")) {
      const isMasque = url.includes("v0a4471");
      calls.push({ kind: "cloudflare", method: opts.method, isMasque });
      if (isMasque ? failMasque : failWg)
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
// App generation returns 2 ready links from state.subUrl.
const readyLinks = (state) => [state.subUrl, state.subUrl + "?format=sr"];
const chatTexts = (calls) => calls.filter((c) =>
  ["sendMessage", "editMessageText"].includes(c.kind)).map((c) => c.body.text || "");

test("generation core private: 1 subscription link Hiddify+Shadowrocket, no documents; group refused; admin unlimited; chat Open App", async () => {
  const { calls, fake } = fakeAll();
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 42 }, env, fake, "combined",
    { silentChat: true, state }), true);
  assert.equal(calls.filter((c) => c.kind === "document").length, 0, "no documents");
  assert.equal(chatTexts(calls).length, 0, "silentChat: nothing to chat");
  const docs = readyLinks(state);
  assert.equal(docs.length, 2, "2 ready links");
  assert.match(docs[1], /\?format=sr$/);
  assert.equal(state.subName, "MYWG+FPWG");
  const token = docs[0].split("/s/")[1];
  const sub = await getSubscription(env, token, fake);
  assert.equal(sub.ok, true);
  assert.equal(sub.blocks.length, 2);
  const srLines = sub.blocks.find((b) => b.kind === "wg").content.trim().split("\n");
  assert.equal(srLines.length, 2, "MYWG+FPWG wg lines");
  const sr = srLines[0];
  assert.ok(sr.startsWith("wg://162.159.192.1:2408?"), sr);
  const srq = new URLSearchParams(sr.split("?")[1].split("#")[0]);
  assert.equal(srq.get("publicKey"), "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=");
  assert.ok(!sr.includes("+"), "no raw + in query");
  assert.equal(srq.get("reserved"), "1,2,3");
  assert.equal(srq.get("ip"), "172.16.0.2/32");
  assert.equal(srq.get("keepalive"), "25");
  assert.ok(sr.includes("dns=1.1.1.1") && sr.includes("ip=172.16.0.2") && sr.includes("udp=1"));
  assert.ok(sr.endsWith("#MYWG"), "auto-name fragment");
  assert.equal(Buffer.from(srq.get("privateKey"), "base64").length, 32);
  const pasteLines = sub.blocks.find((b) => b.kind === "masque").content.trim().split("\n");
  assert.equal(pasteLines.length, 3, "title + MYWG + FPWG masque");
  assert.equal(Buffer.from(pasteLines[0].split("base64:")[1], "base64").toString(), "MYWG+FPWG");
  const link = new URL(pasteLines[1]);
  assert.equal(link.protocol, "masque:");
  assert.equal(decodeURIComponent(link.hash.slice(1)), "MYWG");
  assert.ok(link.searchParams.get("key"));
  assert.ok(!link.searchParams.get("peer").includes("BEGIN"), "peer DER not PEM");
  assert.equal(link.searchParams.get("addr"), "172.16.0.2");
  assert.equal(link.searchParams.get("endpoint"), "162.159.198.1:443");
  assert.equal(link.searchParams.get("cfdef"), "162.159.198.2:443");
  assert.equal(link.searchParams.get("transport"), "auto");
  assert.equal(link.searchParams.get("scanner"), "1");
  assert.ok(!sub.blocks[0].content.includes("secret-token"));
  // Chat /cfwg + /mywg: Open App only, no Cloudflare generation.
  const cfBefore = calls.filter((c) => c.kind === "cloudflare").length;
  for (const text of ["/cfwg", "/mywg", "/fpwg"]) {
    const m = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text } };
    assert.equal(await handleUpdate(m, env, fake), true, text);
    assert.match(calls.at(-1).body.text, /All controls are in the app/, text);
    assert.deepEqual(calls.at(-1).body.reply_markup.inline_keyboard.flat()
      .map((b) => b.text), [">_ Open MySub App"], text);
  }
  assert.equal(calls.filter((c) => c.kind === "cloudflare").length, cfBefore);
  // admin unlimited: generation core immediately again
  const state2 = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 42 }, env, fake, "combined",
    { silentChat: true, state: state2 }), true);
  assert.ok(state2.subUrl && state2.subUrl !== state.subUrl);
  assert.ok(calls.filter((c) => c.kind === "cloudflare").length > cfBefore);
  // group refused in core (private keys), no Cloudflare call
  _resetCooldowns();
  const before = calls.filter((c) => c.kind === "cloudflare").length;
  const groupState = {};
  assert.equal(await handleUsque(
    { chatId: -100, chatType: "supergroup", userId: 43 }, env, fake, "combined",
    { silentChat: true, state: groupState }), false);
  assert.equal(calls.filter((c) => c.kind === "cloudflare").length, before);
  assert.match(groupState.reason, /private chat/);
  assert.equal(groupState.subUrl, undefined);
});

test("help internal + chat aliases are Open App only", async () => {
  assert.match(helpMessage().text, /MYWG \+ FPWG together, 1 subscription link/);
  assert.deepEqual(mainMenu().inline_keyboard.flat().map((b) => b.text),
    [">_ Open MySub App"]);
  for (const p of ["/help", "/masque", "/usque", "/mywg"]) {
    const m = await route(p);
    assert.match(m.text, /All controls are in the app/, p);
    assert.deepEqual(m.reply_markup.inline_keyboard.flat().map((b) => b.text),
      [">_ Open MySub App"], p);
  }
});

test("generation failure: clear state reason, no documents/chat, admin retry works", async () => {
  _resetCooldowns();
  const { calls, fake } = fakeAll({ failMasque: true, failWg: true });
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 42 }, env, fake, "combined",
    { silentChat: true, state }), false);
  assert.equal(calls.filter((c) => c.kind === "document").length, 0);
  assert.equal(chatTexts(calls).length, 0);
  assert.equal(state.failed, true);
  assert.match(state.reason, /generation failed/);
  assert.equal(state.subUrl, undefined);
  // Admin retry with Cloudflare back: succeeds, fresh link.
  const ok = fakeAll();
  const retryState = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 42 }, env, ok.fake, "combined",
    { silentChat: true, state: retryState }), true);
  assert.match(retryState.subUrl, /\/s\/[A-Za-z0-9_-]{40,}/);
});
