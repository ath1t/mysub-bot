import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import { parseAmneziaKey, renameAmneziaKey, encodeAmneziaKey,
  decodeAmneziaKey, setAmneziaKey, getAmneziaKey, clearAmneziaKey,
  AMNEZIA_REDIS_KEY } from "../lib/amnezia.js";
import { handleUpdate, handleAdmin } from "../lib/bot.js";

const SECRET = "test-api-key-secret-value";
const fixture = () => encodeAmneziaKey({
  name: "Amnezia Free", description: "Amnezia Free connection",
  config_version: 2,
  api_config: { service_type: "amnezia-free", service_protocol: "awg",
    user_country_code: "ru" },
  auth_data: { api_key: SECRET },
});

function fake() {
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  const sent = [];
  const pin = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ type: "spki", format: "pem" });
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("api.telegram.org")) {
      sent.push({ method: u.split("/").pop(), ...JSON.parse(opts.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (u.includes("api.cloudflareclient.com")) {
      return opts.method === "POST"
        ? { ok: true, json: async () => ({ id: "dev1", token: "tok" }) }
        : { ok: true, json: async () => ({ id: "dev1", config: {
            interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
            peers: [{ public_key: pin,
              endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" } }] } }) };
    }
    if (u.includes("freeport-edge-board"))
      return { ok: true, json: async () => ({ edges: [{ addr: "162.159.198.1", port: 443 }] }) };
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { const n = Number(kv.get(a[0]) || 0) + 1;
        kv.set(a[0], String(n)); result = n; }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZREVRANGE") result = [...(zsets.get(a[0]) || new Map())]
        .sort((x, y) => y[1] - x[1]).slice(0, Number(a[2]) + 1).map(([m]) => m);
      else if (op === "ZRANGE" || op === "ZRANGEBYSCORE") result = [];
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "HGETALL") result = Object.entries(hashes.get(a[0]) || {})
        .flatMap(([k, v]) => [k, String(v)]);
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      else if (op === "SREM") result = sets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      else if (op === "SCARD") result = sets.get(a[0])?.size || 0;
      else if (op === "KEYS") result = [];
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv, sent };
}
const env = { ADMIN_IDS: "111", BOT_TOKEN: "t", WEBHOOK_SECRET: "s",
  UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "tok",
  REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
const msg = (text, id = 111) => ({ message: { message_id: 9,
  chat: { id: 1, type: "private" }, from: { id }, text } });
const blocks = (sent) => sent.filter((m) => m.text?.includes("<pre>"));
const extract = (t) => t.split("<pre>")[1].split("</pre>")[0]
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

test("rename round-trip: name/description only, credential preserved", () => {
  const renamed = renameAmneziaKey(fixture(), "MYWG01AA");
  assert.match(renamed, /^vpn:\/\//);
  const d = decodeAmneziaKey(renamed);
  assert.equal(d.name, "MYWG01AA");
  assert.equal(d.description, "MYWG01AA");
  assert.equal(d.config_version, 2);
  assert.deepEqual(d.api_config, { service_type: "amnezia-free",
    service_protocol: "awg", user_country_code: "ru" });
  assert.equal(d.auth_data.api_key, SECRET);
});

test("validation: rejects non-API keys without echoing input", () => {
  assert.equal(parseAmneziaKey("vpn://garbage"), null);
  assert.equal(parseAmneziaKey("https://example.com"), null);
  assert.equal(parseAmneziaKey(encodeAmneziaKey({ name: "x" })), null);
  assert.equal(parseAmneziaKey(encodeAmneziaKey(
    { api_config: {}, auth_data: {} })), null);
  assert.equal(parseAmneziaKey(encodeAmneziaKey(
    { api_config: {}, auth_data: { api_key: "" } })), null);
  assert.ok(parseAmneziaKey(fixture()));
});

test("/setamnezia stores ciphertext only, deletes command, no logging; /clearamnezia removes", async () => {
  const { fetchImpl, kv, sent } = fake();
  const logs = [];
  const orig = console.log, origErr = console.error;
  console.log = (...a) => logs.push(a.join(" "));
  console.error = (...a) => logs.push(a.join(" "));
  try {
    assert.equal(await handleUpdate(msg(`/setamnezia ${fixture()}`), env, fetchImpl), true);
  } finally { console.log = orig; console.error = origErr; }
  const stored = kv.get(AMNEZIA_REDIS_KEY);
  assert.match(stored, /^v1\./);
  assert.ok(!stored.includes(SECRET), "no plaintext api_key in Redis");
  assert.ok(!JSON.stringify(sent).includes(SECRET), "key never echoed");
  assert.ok(!logs.join(" ").includes(SECRET), "key never logged");
  assert.ok(sent.some((m) => m.method === "deleteMessage" && m.message_id === 9));
  assert.match(sent.at(-1).text, /Amnezia key saved/);
  assert.equal(await getAmneziaKey(env, fetchImpl), fixture());
  assert.equal(await handleUpdate(msg("/clearamnezia"), env, fetchImpl), true);
  assert.equal(kv.get(AMNEZIA_REDIS_KEY), undefined);
  assert.equal(await getAmneziaKey(env, fetchImpl), null);
  assert.equal(await clearAmneziaKey(env, fetchImpl), true);
  assert.deepEqual(await setAmneziaKey(env, "vpn://bad", fetchImpl),
    { ok: false, reason: "invalid" });
});

test("admin gate: non-admin set/generate silently ignored", async () => {
  const { fetchImpl, kv, sent } = fake();
  assert.equal(await handleUpdate(msg(`/setamnezia ${fixture()}`, 999), env, fetchImpl), false);
  assert.equal(kv.get(AMNEZIA_REDIS_KEY), undefined);
  assert.equal(sent.length, 0);
  assert.equal(await handleAdmin({ chatId: 1, userId: 999 }, env, fetchImpl,
    `/setamnezia ${fixture()}`), null);
});

test("MYWG + FPWG generation: renamed Amnezia + Hiddify, re-copy exact", async () => {
  const { fetchImpl, kv, sent } = fake();
  await setAmneziaKey(env, fixture(), fetchImpl);
  assert.equal(await handleUpdate(msg("/mywg"), env, fetchImpl), true);
  let delivered = blocks(sent);
  assert.equal(delivered.length, 2);
  assert.match(delivered[0].text, /1\/2 (MYWG\d{2,}[A-Z]{2}) Amnezia/);
  const myName = delivered[0].text.match(/MYWG\d{2,}[A-Z]{2}/)[0];
  const amz = decodeAmneziaKey(extract(delivered[0].text).trim());
  assert.equal(amz.name, myName);
  assert.equal(amz.description, myName);
  assert.equal(amz.auth_data.api_key, SECRET);
  assert.match(delivered[0].text, /does NOT revoke Amnezia/);
  assert.match(delivered[1].text, /2\/2 MYWG\d{2,}[A-Z]{2} Hiddify/);
  assert.ok(delivered[1].text.includes("masque://"));
  for (const [, v] of kv) assert.ok(!String(v).includes(SECRET),
    "no plaintext api_key anywhere in Redis");
  // re-copy re-sends exact renamed block
  sent.length = 0;
  assert.equal(await handleUpdate(msg(`/recopy ${myName}`), env, fetchImpl), true);
  const resent = blocks(sent);
  assert.equal(resent.length, 2);
  assert.equal(extract(resent[0].text), extract(delivered[0].text));
  assert.match(resent[0].text, /does NOT revoke Amnezia/);
  // FPWG renamed FPWGxx for consistency
  sent.length = 0;
  const cb = { callback_query: { id: "1", data: "fpwg-now", from: { id: 111 },
    message: { message_id: 5, chat: { id: 1, type: "private" } } } };
  assert.equal(await handleUpdate(cb, env, fetchImpl), true);
  delivered = blocks(sent);
  assert.equal(delivered.length, 2);
  const fpName = delivered[0].text.match(/FPWG\d{2,}[A-Z]{2}/)[0];
  assert.equal(decodeAmneziaKey(extract(delivered[0].text).trim()).name, fpName);
  assert.match(delivered[1].text, /2\/2 FPWG\d{2,}[A-Z]{2} Hiddify/);
});

test("not set: 2 blocks with placeholder instruction", async () => {
  const { fetchImpl, sent } = fake();
  assert.equal(await handleUpdate(msg("/mywg"), env, fetchImpl), true);
  const delivered = blocks(sent);
  assert.equal(delivered.length, 2);
  assert.ok(delivered[0].text.includes("/setamnezia"));
  assert.ok(delivered[0].text.includes("Amnezia key not set"));
  assert.ok(delivered[1].text.includes("masque://"));
});

test("setamnezia always replies: @bot suffix, bracketed key, delete failure", async () => {
  const { fetchImpl, kv, sent } = fake();
  const flaky = async (url, opts) => {
    if (String(url).includes("deleteMessage")) throw new Error("tg down");
    return fetchImpl(url, opts);
  };
  assert.equal(await handleUpdate(
    msg(`/setamnezia@mysubmm_bot <${fixture()}>`), env, flaky), true);
  assert.match(kv.get(AMNEZIA_REDIS_KEY), /^v1\./);
  assert.match(sent.at(-1).text, /Amnezia key saved/);
  // invalid key also replies, never silent
  sent.length = 0;
  assert.equal(await handleUpdate(msg("/setamnezia vpn://bad"), env, fetchImpl), true);
  assert.match(sent.at(-1).text, /Invalid Amnezia key/);
});
