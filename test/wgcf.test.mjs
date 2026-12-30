import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  generateKeypair, registrationPayload, parseRegistration, buildProfile,
  generateWarpProfile, checkCooldown, _resetCooldowns, WARP_REG_URL,
} from "../lib/wgcf.js";
import { handleUpdate, route, mainMenu } from "../lib/bot.js";

const REG_RESPONSE = {
  id: "device-id",
  token: "secret-token",
  account: { id: "acct", account_type: "free" },
  config: {
    client_id: "AAAA",
    interface: { addresses: { v4: "172.16.0.2", v6: "2606:4700:110:8f85:1234:5678:9abc:def0" } },
    peers: [{
      public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=",
      endpoint: { host: "engage.cloudflareclient.com:2408", v4: "162.159.192.1:2408" },
    }],
  },
};

beforeEach(() => _resetCooldowns());

test("keypair is WireGuard base64, 32 bytes, clamped private", () => {
  const { publicKey, privateKey } = generateKeypair();
  for (const k of [publicKey, privateKey]) {
    assert.match(k, /^[A-Za-z0-9+/]{43}=$/);
    assert.equal(Buffer.from(k, "base64").length, 32);
  }
  const raw = Buffer.from(privateKey, "base64");
  assert.equal(raw[0] & 7, 0);
  assert.equal(raw[31] & 0x80, 0);
  assert.equal(raw[31] & 0x40, 0x40);
});

test("registration payload mirrors wgcf", () => {
  const p = registrationPayload("PUBKEY", new Date("2026-12-30T00:00:00Z"));
  assert.equal(p.key, "PUBKEY");
  assert.equal(p.install_id, "");
  assert.equal(p.fcm_token, "");
  assert.equal(p.tos, "2026-12-30T00:00:00.000Z");
  assert.equal(p.model, "PC");
  assert.equal(p.key_type, "curve25519");
  assert.equal(p.tunnel_type, "wireguard");
  assert.equal(p.locale, "en_US");
  assert.ok(!("type" in p));
});

test("parse + build profile", () => {
  const parsed = parseRegistration(REG_RESPONSE);
  assert.deepEqual(parsed, {
    v4: "172.16.0.2",
    v6: "2606:4700:110:8f85:1234:5678:9abc:def0",
    peerKey: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=",
    endpoint: "engage.cloudflareclient.com:2408",
  });
  const conf = buildProfile({ privateKey: "PRIV=", ...parsed });
  assert.match(conf, /\[Interface\]\nPrivateKey = PRIV=\nAddress = 172\.16\.0\.2\/32, 2606:4700:110:8f85:1234:5678:9abc:def0\/128\nDNS = 1\.1\.1\.1, 1\.0\.0\.1, 2606:4700:4700::1111, 2606:4700:4700::1001\nMTU = 1280/);
  assert.match(conf, /\[Peer\]\nPublicKey = bmXOC\+F1FxEMF9dyiK2H5\/1SUtzH0JuVo51h2wPfgyo=\nAllowedIPs = 0\.0\.0\.0\/0, ::\/0\nEndpoint = engage\.cloudflareclient\.com:2408\nPersistentKeepalive = 25/);
});

test("parse rejects injection / malformed responses, defaults bad endpoint", () => {
  assert.throws(() => parseRegistration({}));
  assert.throws(() => parseRegistration({ config: { interface: { addresses: { v4: "1.2.3.4\n[Peer]", v6: "::1" } }, peers: REG_RESPONSE.config.peers } }));
  const badEndpoint = structuredClone(REG_RESPONSE);
  badEndpoint.config.peers[0].endpoint.host = "evil\n[Peer]\nEndpoint = x";
  assert.equal(parseRegistration(badEndpoint).endpoint, "engage.cloudflareclient.com:2408");
});

test("generateWarpProfile posts public key only, returns conf", async () => {
  let seen;
  const fake = async (url, opts) => {
    if (opts.method === "POST") seen = { url, opts, body: JSON.parse(opts.body) };
    return { ok: true, status: 200, json: async () => REG_RESPONSE };
  };
  const conf = await generateWarpProfile(fake);
  assert.equal(seen.url, WARP_REG_URL);
  assert.equal(seen.opts.headers["CF-Client-Version"], "a-6.38.9-5641");
  assert.match(seen.body.key, /^[A-Za-z0-9+/]{43}=$/);
  const priv = conf.match(/PrivateKey = (\S+)/)[1];
  assert.notEqual(priv, seen.body.key);
  assert.ok(!JSON.stringify(seen.body).includes(priv), "private key must not go to Cloudflare");
  const fail = async () => ({ ok: false, status: 429, json: async () => ({}) });
  await assert.rejects(() => generateWarpProfile(fail), /429/);
});

function fakeTelegramAndCloudflare({ regOk = true } = {}) {
  const calls = [];
  const fake = async (url, opts = {}) => {
    if (url.includes("api.cloudflareclient.com")) {
      calls.push({ kind: "cloudflare", method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
      return regOk
        ? { ok: true, status: 200, json: async () => REG_RESPONSE }
        : { ok: false, status: 500, json: async () => ({}) };
    }
    if (url.endsWith("/sendDocument")) {
      const form = opts.body;
      calls.push({
        kind: "document",
        chatId: form.get("chat_id"),
        filename: form.get("document").name,
        caption: form.get("caption"),
        conf: await form.get("document").text(),
      });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    calls.push({ kind: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  return { calls, fake };
}

const env = { BOT_TOKEN: "TEST" };
const privMsg = (id = 42) => ({ message: { chat: { id: 7, type: "private" }, from: { id }, text: "/cfwg" } });

test("/cfwg private: sends conf document only to requester, key nowhere else", async () => {
  const { calls, fake } = fakeTelegramAndCloudflare();
  assert.equal(await handleUpdate(privMsg(), env, fake), true);
  const doc = calls.find((c) => c.kind === "document");
  assert.ok(doc);
  assert.equal(doc.chatId, "7");
  assert.equal(doc.filename, "mysub-cfwg.conf");
  assert.match(doc.caption, /CFWG/);
  assert.match(doc.conf, /PrivateKey = [A-Za-z0-9+/]{43}=/);
  assert.match(doc.caption, /PRIVATE KEY/);
  const priv = doc.conf.match(/PrivateKey = (\S+)/)[1];
  for (const c of calls) {
    if (c.kind === "document") continue;
    assert.ok(!JSON.stringify(c).includes(priv), `private key leaked in ${c.kind}`);
  }
  assert.ok(calls.findIndex((c) => c.kind === "cloudflare") < calls.findIndex((c) => c.kind === "document"));
});

test("/cfwg group + callback in group: refused, no Cloudflare call", async () => {
  const { calls, fake } = fakeTelegramAndCloudflare();
  const group = { message: { chat: { id: -100, type: "supergroup" }, from: { id: 42 }, text: "/cfwg" } };
  assert.equal(await handleUpdate(group, env, fake), true);
  assert.equal(calls.filter((c) => c.kind === "cloudflare").length, 0);
  assert.equal(calls.filter((c) => c.kind === "document").length, 0);
  assert.match(calls.find((c) => c.kind === "sendMessage").body.text, /private chat/);
});

test("/cfwg cooldown: second request throttled, no second registration", async () => {
  const { calls, fake } = fakeTelegramAndCloudflare();
  await handleUpdate(privMsg(), env, fake);
  await handleUpdate(privMsg(), env, fake);
  assert.equal(calls.filter((c) => c.kind === "cloudflare" && c.method === "POST").length, 1);
  assert.equal(calls.filter((c) => c.kind === "document").length, 1);
  assert.match(calls.at(-1).body.text, /wait \d+s/);
  // different user unaffected; cooldown math with injected clock
  assert.equal(checkCooldown("other", Date.now()), 0);
  _resetCooldowns();
  assert.equal(checkCooldown("u", 1_000_000), 0);
  assert.equal(checkCooldown("u", 1_030_000), 30);
  assert.equal(checkCooldown("u", 1_061_000), 0);
});

test("/cfwg Cloudflare failure: generic error, no document", async () => {
  const { calls, fake } = fakeTelegramAndCloudflare({ regOk: false });
  assert.equal(await handleUpdate(privMsg(), env, fake), true);
  assert.equal(calls.filter((c) => c.kind === "document").length, 0);
  assert.match(calls.at(-1).body.text, /generation failed/);
});

test("help + menu mention CFWG, aliases kept, route fallback", async () => {
  assert.match((await route("/help")).text, /\/cfwg — CFWG/);
  const buttons = mainMenu().inline_keyboard.flat();
  assert.ok(buttons.some((b) => b.callback_data === "cfwg" && /CFWG/.test(b.text)));
  assert.ok(buttons.some((b) => b.callback_data === "warp" && /CFWG links/.test(b.text)));
  assert.match((await route("/cfwg")).text, /private chat/);
  assert.match((await route("/wgcf")).text, /private chat/); // alias
});
