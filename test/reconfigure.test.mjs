import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { handleApp } from "../lib/app.js";
import { recordIssuance, createSubscription, getSubscription,
  getIssuance } from "../lib/admin.js";
import { reconfigureBlocks } from "../lib/reconfigure.js";

const env = { BOT_TOKEN: "t", ADMIN_IDS: "42",
  UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "x",
  REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
function initData(id) {
  const p = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "T" }) });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}
function fakeRedis() {
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  return async (url, opts = {}) => {
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      } else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { result = Number(kv.get(a[0]) || 0) + 1; kv.set(a[0], String(result)); }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      return { result };
    });
    return { ok: true, json: async () => out };
  };
}
const blocks = () => [
  { kind: "masque", content:
    "#profile-title: base64:U1VC\n" +
    "masque://id1?endpoint=162.159.198.1%3A443&cfdef=162.159.198.2%3A443#MYWG\n" +
    "masque://id2?endpoint=162.159.198.1%3A443&cfdef=162.159.198.2%3A443#FPWG\n" },
  { kind: "wg", content:
    "wg://162.159.192.1:2408?privateKey=a#MYWG\n" +
    "wg://162.159.192.1:2408?privateKey=b#FPWG\n" },
];
const results = [
  { kind: "masque", addr: "162.159.199.2", port: 8443, ms: 40, outcome: "answered" },
  { kind: "masque", addr: "162.159.198.2", port: 4443, ms: 60, outcome: "answered" },
  { kind: "wg", addr: "188.114.97.1", port: 4500, ms: 50, outcome: "answered" },
];

test("reconfigureBlocks: FPWG endpoints move, MYWG untouched", () => {
  const next = reconfigureBlocks(blocks(), {
    masque: { h3: { addr: "162.159.199.2", port: 8443 },
      h2: { addr: "162.159.198.2", port: 4443 } },
    wg: { addr: "188.114.97.1", port: 4500 } });
  assert.ok(next[0].content.includes("endpoint=162.159.199.2%3A8443"));
  assert.ok(next[0].content.includes("cfdef=162.159.198.2%3A4443"));
  assert.equal(next[0].content.match(/endpoint=162\.159\.198\.1/g).length, 1);
  assert.ok(next[1].content.includes("wg://188.114.97.1:4500"));
  assert.ok(next[1].content.includes("wg://162.159.192.1:2408"));
  assert.equal(reconfigureBlocks(blocks(), { masque: null, wg: null }), null);
  assert.equal(reconfigureBlocks(blocks(), {
    masque: { h3: { addr: "8.8.8.8", port: 443 } }, wg: null }), null);
});

test("device probe re-configure: own + admin, same link, stranger denied", async () => {
  const fetchImpl = fakeRedis();
  const id = await recordIssuance(env, { type: "combined", userId: 7,
    endpoint: "old", account: { id: "d1", token: "t", apiVersion: "v0a5641" },
    copyBlocks: blocks() }, fetchImpl);
  const sub = await createSubscription(env,
    { ids: [id], name: "SUB01AA", type: "combined", blocks: blocks() }, fetchImpl);
  const call = (uid, body) => handleApp(env, { initData: initData(uid), ...body }, fetchImpl);

  const mine = await call(7, { action: "reconfigure", id, results });
  assert.equal(mine.status, 200, JSON.stringify(mine.json));
  assert.equal(mine.json.hiddify, sub.url); // same link
  assert.match(mine.json.endpoint, /your device probe/);
  const live = await getSubscription(env, sub.token, fetchImpl);
  assert.ok(live.blocks[0].content.includes("162.159.199.2"));
  assert.ok(live.blocks[1].content.includes("188.114.97.1:4500"));
  assert.match((await getIssuance(env, id, fetchImpl)).endpoint, /device probe/);

  const stranger = await call(99, { action: "reconfigure", id, results });
  assert.equal(stranger.status, 404);
  const adm = await call(42, { action: "reconfigure", id, results });
  assert.equal(adm.status, 200);
  assert.equal(adm.json.hiddify, sub.url);
});

test("app: device probe naming, no Subscriptions in admin panel", async () => {
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  assert.ok(html.includes("Device probe / re-configure endpoints"));
  assert.ok(html.includes("Device probe + generate"));
  assert.ok(!html.includes("tab-subs") && !html.includes("loadSubs"));
  assert.ok(!/phone probe/i.test(html));
  const r = await handleApp(env,
    { action: "subscriptions", initData: initData(42) }, fakeRedis());
  assert.equal(r.status, 400); // removed for admin too
});
