import test from "node:test";
import assert from "node:assert/strict";
import { generateWgKeypair, buildWgConf, generateWgAccount, buildAmneziaVpnLink, decodeAmneziaVpnLink, buildShadowrocketLink, warpHeaders, reservedFromClientId, pickWgEndpoint, WG_ENDPOINTS } from "../lib/wgcf.js";
import { validWgEdge, fetchFreeportWgEdge } from "../lib/freeport.js";
import { handleUpdate } from "../lib/bot.js";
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

test("/fpwg flow: exactly 2 copyable blocks, no documents", async () => {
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
  const msg = { callback_query: { id: "1", data: "fpwg-now", from: { id: 42 }, message: { message_id: 5, chat: { id: 7, type: "private" } } } };
  assert.equal(await handleUpdate(msg, env, fake), true);
  const texts = calls.filter((c) => c.kind === "sendMessage").map((c) => c.body.text);
  const codeTexts = texts.filter((t) => t.includes("<pre>"));
  assert.match(codeTexts[0], /1\/2 FPWG Hiddify/);
  assert.ok(codeTexts[0].includes("masque://"));
  assert.ok(codeTexts[0].includes("Edge by Freeport"));
  assert.equal(calls.filter((c) => c.kind === "document").length, 0, "no documents");
  assert.match(codeTexts[1], /2\/2 FPWG Shadowrocket/);
  assert.ok(codeTexts[1].includes("wg://162.159.192.84:1701?"), "Freeport WG edge verbatim");
  assert.ok(codeTexts[1].includes("reserved=1/2/3"));
  assert.ok(codeTexts[1].includes("Edge by Freeport"));
  assert.equal(texts.filter((t) => t.includes("<pre>")).length, 2, "exactly 2 copy blocks");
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

test("shadowrocket wg:// link: raw keys, reserved slash, name fragment", () => {
  const { privateKey, publicKey } = generateWgKeypair();
  const link = buildShadowrocketLink({ privateKey, addressV4: "172.16.0.2",
    peerPublicKey: publicKey, endpoint: "162.159.192.1:2408",
    reserved: [1, 2, 3], name: "MYWG01AA" });
  assert.ok(link.startsWith("wg://162.159.192.1:2408?"));
  assert.ok(link.includes(`publicKey=${publicKey}`), "raw public key");
  assert.ok(link.includes(`privateKey=${privateKey}`), "raw private key");
  assert.ok(!link.includes("%2B") && !link.includes("%2F") && !link.includes("%3D"),
    "no URL-encoded key bytes");
  assert.ok(link.includes("reserved=1/2/3"));
  assert.ok(link.includes("dns=1.1.1.1") && link.includes("ip=172.16.0.2"));
  assert.ok(link.includes("mtu=1280") && link.includes("udp=1"));
  assert.ok(link.endsWith("#MYWG01AA"));
  // decode round-trip: params parse back to exact key bytes
  const q = Object.fromEntries(link.split("?")[1].split("#")[0].split("&")
    .map((kv) => { const i = kv.indexOf("="); return [kv.slice(0, i), kv.slice(i + 1)]; }));
  assert.equal(q.privateKey, privateKey);
  assert.equal(q.publicKey, publicKey);
  assert.equal(q.reserved, "1/2/3");
  assert.throws(() => buildShadowrocketLink({ privateKey, addressV4: "bad",
    peerPublicKey: publicKey, endpoint: "162.159.192.1:2408" }));
});
