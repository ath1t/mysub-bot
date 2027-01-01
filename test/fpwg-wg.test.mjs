import test from "node:test";
import assert from "node:assert/strict";
import { generateWgKeypair, buildWgConf, generateWgAccount, buildAmneziaVpnLink, decodeAmneziaVpnLink, buildShadowrocketLink, warpHeaders, reservedFromClientId, pickWgEndpoint, WG_ENDPOINTS } from "../lib/wgcf.js";
import { validWgEdge, fetchFreeportWgEdge } from "../lib/freeport.js";
import { handleUpdate, handleUsque } from "../lib/bot.js";
import { getSubscription } from "../lib/admin.js";
import { generateKeyPairSync } from "node:crypto";

test("wg keypair raw 32-byte base64 + conf shape", () => {
  const { privateKey, publicKey } = generateWgKeypair();
  assert.equal(Buffer.from(privateKey, "base64").length, 32);
  assert.equal(Buffer.from(publicKey, "base64").length, 32);
  const conf = buildWgConf({ privateKey, addressV4: "172.16.0.2",
    peerPublicKey: publicKey,
    endpoint: "162.159.192.84:1701" });
  assert.ok(conf.startsWith("[Interface]\n")); // no comment breaking import
  assert.match(conf, /Address = 172\.16\.0\.2\/32/);
  assert.match(conf, /DNS = 1\.1\.1\.1, 1\.0\.0\.1/);
  assert.match(conf, /AllowedIPs = 0\.0\.0\.0\/0/);
  assert.ok(!conf.includes("::/0"));
  assert.match(conf, /Endpoint = 162\.159\.192\.84:1701/);
  assert.ok(!/^Reserved/m.test(conf), "Amnezia parser rejects Reserved");
  // AmneziaWG: junk randomised in range, S/H standard for WARP server
  const num = (k) => Number(conf.match(new RegExp(`^${k} = (\\d+)$`, "m"))[1]);
  assert.ok(num("Jc") >= 3 && num("Jc") <= 5);
  assert.ok(num("Jmin") >= 40 && num("Jmin") <= 90);
  assert.ok(num("Jmax") > num("Jmin") && num("Jmax") <= 70);
  assert.match(conf, /^S1 = 0$/m); assert.match(conf, /^S2 = 0$/m);
  assert.match(conf, /^H1 = 1$/m); assert.match(conf, /^H2 = 2$/m);
  assert.match(conf, /^H3 = 3$/m); assert.match(conf, /^H4 = 4$/m);
  assert.match(conf, /^MTU = 1200$/m);
});

test("freeport WG edge validation + verbatim fetch", async () => {
  assert.ok(validWgEdge({ addr: "162.159.192.84", port: 1701 }));
  assert.ok(validWgEdge({ addr: "188.114.97.1", port: 4500 }));
  assert.equal(validWgEdge({ addr: "162.159.198.1", port: 443 }), false);
  assert.equal(validWgEdge({ addr: "8.8.8.8", port: 2408 }), false);
  const ok = async () => ({ ok: true, json: async () => ({ edges: [
    { addr: "8.8.8.8", port: 2408 }, { addr: "162.159.193.5", port: 500 }] }) });
  assert.deepEqual(await fetchFreeportWgEdge(ok), { addr: "162.159.193.5", port: 500 });
  assert.equal(await fetchFreeportWgEdge(async () => { throw new Error("down"); }), null);
});

test("generateWgAccount registers + conf endpoint verbatim", async () => {
  const fake = async (url, opts) => {
    assert.ok(url.includes("v0a5641/reg"));
    const body = JSON.parse(opts.body);
    assert.equal(Buffer.from(body.key, "base64").length, 32);
    return { ok: true, json: async () => ({ id: "wg1", token: "tok", config: {
      client_id: Buffer.from([9, 8, 7]).toString("base64"),
      interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
      peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=" }] } }) };
  };
  const { conf, account } = await generateWgAccount("162.159.192.84:1701", fake);
  assert.match(conf, /Endpoint = 162\.159\.192\.84:1701/);
  assert.ok(!/^Reserved/m.test(conf), "no Reserved line");
  assert.deepEqual(account, { id: "wg1", token: "tok", apiVersion: "v0a5641" });
  // client_id [9,8,7] encoded into H1-H4 type word bytes 1-3
  for (const [k,v] of Object.entries({H1:117967105,H2:117967106,H3:117967107,H4:117967108}))
    assert.match(conf, new RegExp(`^${k} = ${v}$`, "m"));
});

test("generation core: 1 subscription link, no documents/chat; chat Open App", async () => {
  const pin = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ type: "spki", format: "pem" });
  const calls = [];
  const fake = async (url, opts = {}) => {
    if (url.includes("freeport-edge-board")) {
      const p = new URL(url).searchParams.get("p");
      const edge = p === "wireguard" ? { addr: "162.159.192.84", port: 1701 }
        : p === "masque-h3" ? { addr: "162.159.198.1", port: 4500 }
        : { addr: "162.159.198.114", port: 8095 };
      return { ok: true, json: async () => ({ edges: [edge] }) };
    }
    if (url.includes("api.cloudflareclient.com")) {
      if (url.includes("v0a5641")) return { ok: true, json: async () => ({
        id: "wg1", token: "tok", config: {
          client_id: Buffer.from([1, 2, 3]).toString("base64"),
          interface: { addresses: { v4: "172.16.0.2/32" } },
          peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=" }] } }) };
      return opts.method === "POST"
        ? { ok: true, json: async () => ({ id: "dev1", token: "tok2" }) }
        : { ok: true, json: async () => ({ id: "dev1", config: {
            interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
            peers: [{ public_key: pin, endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" } }] } }) };
    }
    if (url.endsWith("/sendDocument")) {
      calls.push({ kind: "document", caption: opts.body.get("caption") });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    calls.push({ kind: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const env = { BOT_TOKEN: "t", WEBHOOK_SECRET: "s", ADMIN_IDS: "42" };
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 42 }, env, fake, "combined",
    { silentChat: true, state }), true);
  assert.equal(state.subName, "MYWG+FPWG");
  assert.match(state.subUrl, /mysub-bot\.vercel\.app\/s\/[A-Za-z0-9_-]{40,}/);
  assert.equal(calls.length, 0, "silentChat: no chat/documents");
  const token = state.subUrl.split("/s/")[1];
  const sub = await getSubscription(env, token, fake);
  assert.equal(sub.ok, true);
  const masque = sub.blocks.find((b) => b.kind === "masque").content;
  const wg = sub.blocks.find((b) => b.kind === "wg").content;
  assert.equal(masque.match(/masque:\/\//g).length, 2, "MYWG+FPWG masque profiles");
  assert.ok(masque.includes("4500"), "Freeport MASQUE edge port");
  assert.equal(wg.match(/wg:\/\//g).length, 2, "MYWG+FPWG wg lines");
  assert.ok(wg.includes("wg://162.159.192.84:1701?"), "Freeport WG edge verbatim");
  assert.ok(wg.includes("reserved=1%2C2%2C3"));
  // Stale chat generate callback: Open App only, no generation/documents.
  const msg = { callback_query: { id: "1", data: "fpwg-now", from: { id: 42 }, message: { message_id: 5, chat: { id: 7, type: "private" } } } };
  assert.equal(await handleUpdate(msg, env, fake), true);
  assert.deepEqual(calls.map((c) => c.kind), ["answerCallbackQuery", "editMessageText"]);
  assert.match(calls.at(-1).body.text, /All controls are in the app/);
  assert.deepEqual(calls.at(-1).body.reply_markup.inline_keyboard.flat()
    .map((b) => b.text), [">_ Open MySub App"]);
});

test("amnezia vpn:// exact client schema: amnezia-awg container", () => {
  const { privateKey, publicKey } = generateWgKeypair();
  const conf = buildWgConf({ privateKey, addressV4: "172.16.0.2",
    peerPublicKey: publicKey, endpoint: "162.159.192.1:2408" });
  const link = buildAmneziaVpnLink(conf, "MYWG01AA");
  assert.match(link, /^vpn:\/\/[A-Za-z0-9_-]+$/);
  const d = decodeAmneziaVpnLink(link);
  assert.equal(d.description, "MYWG01AA");
  assert.equal(d.defaultContainer, "amnezia-awg");
  assert.equal(d.hostName, "162.159.192.1");
  assert.equal(d.port, undefined);
  assert.equal(d.dns1, "1.1.1.1"); assert.equal(d.dns2, "1.0.0.1");
  assert.equal(d.containers[0].container, "amnezia-awg");
  const awg = d.containers[0].awg;
  assert.equal(awg.config, undefined);
  assert.equal(awg.isThirdPartyConfig, true);
  assert.equal(awg.port, "2408");
  assert.equal(awg.transport_proto, "udp");
  const last = JSON.parse(awg.last_config);
  assert.equal(last.config, conf);
  assert.equal(last.hostName, "162.159.192.1");
  assert.equal(last.port, 2408);
  assert.equal(last.client_priv_key, privateKey);
  assert.equal(last.client_ip, "172.16.0.2/32");
  assert.equal(last.server_pub_key, publicKey);
  assert.equal(last.persistent_keep_alive, "25");
  assert.equal(last.mtu, "1200");
  assert.deepEqual(last.allowed_ips, ["0.0.0.0/0"]);
  assert.match(last.Jc, /^\d+$/); assert.equal(last.H4, "4");
  assert.equal(last.Endpoint, undefined);
});

test("reserved bytes encode into H1-H4; endpoint rotation list", () => {
  assert.deepEqual(reservedFromClientId(Buffer.from([1,2,3]).toString("base64")), [1,2,3]);
  assert.equal(reservedFromClientId(""), null);
  assert.deepEqual(warpHeaders([1,2,3]), [50462977,50462978,50462979,50462980]);
  assert.deepEqual(warpHeaders(null), [1,2,3,4]);
  assert.ok(WG_ENDPOINTS.includes(pickWgEndpoint(() => Buffer.from([0,7]))));
  assert.equal(new Set(WG_ENDPOINTS).size, WG_ENDPOINTS.length);
});

test("shadowrocket wg:// link: encoded keys, reserved comma, /32, keepalive", () => {
  // keys containing +/= prove percent-encoding (raw + form-decodes to space)
  const privateKey = "ab+cd/ef" + "A".repeat(35) + "=";
  const publicKey = "xy+zw/12" + "B".repeat(35) + "=";
  const link = buildShadowrocketLink({ privateKey, addressV4: "172.16.0.2",
    peerPublicKey: publicKey, endpoint: "162.159.192.1:2408",
    reserved: [1, 2, 3], name: "MYWG01AA" });
  assert.ok(link.startsWith("wg://162.159.192.1:2408?"));
  assert.ok(!link.includes("+"), "no raw + to form-decode into space");
  assert.ok(link.endsWith("#MYWG01AA"));
  const q = new URLSearchParams(link.split("?")[1].split("#")[0]);
  assert.equal(q.get("privateKey"), privateKey);
  assert.equal(q.get("publicKey"), publicKey);
  assert.equal(q.get("reserved"), "1,2,3");
  assert.equal(q.get("dns"), "1.1.1.1,1.0.0.1");
  assert.equal(q.get("ip"), "172.16.0.2/32");
  assert.equal(q.get("mtu"), "1280");
  assert.equal(q.get("keepalive"), "25");
  assert.equal(q.get("udp"), "1");
  assert.equal(q.get("obfs"), "amneziawg");
  const obfs = JSON.parse(q.get("obfsParam"));
  assert.deepEqual(Object.keys(obfs).sort(),
    ["h1","h2","h3","h4","jc","jmax","jmin","s1","s2","s3","s4"]);
  for (const v of Object.values(obfs)) assert.equal(typeof v, "string");
  assert.ok(+obfs.jc >= 3 && +obfs.jc <= 5);
  assert.ok(+obfs.jmin >= 40 && +obfs.jmin <= 50);
  assert.ok(+obfs.jmax > +obfs.jmin && +obfs.jmax <= 70);
  assert.deepEqual([obfs.s1, obfs.s2, obfs.s3, obfs.s4], ["0","0","0","0"]);
  // H bands encode reserved [1,2,3]: 50462977..80 as min-max
  assert.deepEqual([obfs.h1, obfs.h2, obfs.h3, obfs.h4],
    [50462977,50462978,50462979,50462980].map((h) => `${h}-${h}`));
  // several rounds: obfsParam JSON exact decode every time
  for (let i = 0; i < 5; i++) {
    const l = buildShadowrocketLink({ privateKey, addressV4: "172.16.0.2",
      peerPublicKey: publicKey, endpoint: "162.159.193.1:1701",
      reserved: [9, 8, 7], name: "FPWG01AA" });
    const qq = new URLSearchParams(l.split("?")[1].split("#")[0]);
    const o = JSON.parse(qq.get("obfsParam"));
    assert.equal(qq.get("obfs"), "amneziawg");
    assert.equal(o.h1, `${warpHeaders([9,8,7])[0]}-${warpHeaders([9,8,7])[0]}`);
    assert.ok(+o.jc >= 3 && +o.jmax <= 70);
  }
  assert.throws(() => buildShadowrocketLink({ privateKey, addressV4: "bad",
    peerPublicKey: publicKey, endpoint: "162.159.192.1:2408" }));
});
