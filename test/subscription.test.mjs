import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { recordIssuance, createSubscription, getSubscription,
  getSubscriptionLink, terminateIssuance, deleteIssuance,
  setUserBan, userHash, setIssuanceLimit } from "../lib/admin.js";
import { handleSubscription, pickFormat } from "../api/s.js";

// Minimal Redis pipeline fake (same shape as recopy.test).
function fake() {
  const kv = new Map(), sets = new Map();
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.cloudflareclient.com"))
      return { ok: true, status: 200, json: async () => ({}) };
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      } else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) || sets.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { const n = Number(kv.get(a[0]) || 0) + 1;
        kv.set(a[0], String(n)); result = n; }
      else if (op === "ZADD" || op === "ZREM" || op === "HINCRBY") result = 1;
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      else if (op === "SREM") result = sets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv };
}
const env = { ADMIN_IDS: "111", BOT_TOKEN: "t", WEBHOOK_SECRET: "s",
  UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "tok",
  REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
const acct = { id: "dev-1", token: "tok", apiVersion: "v0a5641" };
const BLOCKS = [
  { kind: "masque", content: "#profile-title: base64:TVlXRzAxQUE=\nmasque://id?key=PRIV#MYWG01AA" },
  { kind: "wg", content: "wg://162.159.192.1:2408?privateKey=PRIV#MYWG01AA" },
];
async function setup() {
  const { fetchImpl, kv } = fake();
  const id = await recordIssuance(env, { type: "mywg-hiddify", userId: 999,
    endpoint: "masque", account: acct, name: "MYWG01AA", copyBlocks: BLOCKS }, fetchImpl);
  const sub = await createSubscription(env,
    { ids: [id], name: "MYWG01AA", type: "mywg", blocks: BLOCKS }, fetchImpl);
  return { fetchImpl, kv, id, sub };
}
const req = (path, ua = "") => ({ url: `https://mysub-bot.vercel.app${path}`,
  headers: { "user-agent": ua } });

test("subscription: token hashed, blocks ciphertext, formats + UA", async () => {
  const { fetchImpl, kv, sub } = await setup();
  assert.match(sub.url, /^https:\/\/mysub-bot\.vercel\.app\/s\/[A-Za-z0-9_-]{43}$/);
  const stored = [...kv.entries()].find(([k]) => k.startsWith("mysub:sub:"));
  assert.ok(stored && !stored[0].includes(sub.token), "hash key only");
  assert.ok(!stored[1].includes("PRIV") && !stored[1].includes(sub.token));
  for (let i = 0; i < 3; i++) { // several rounds
    const h = await handleSubscription(req(`/s/${sub.token}`), env, fetchImpl);
    assert.equal(h.status, 200);
    assert.match(h.body, /masque:\/\//);
    assert.equal(Buffer.from(h.headers["profile-title"].split("base64:")[1], "base64").toString(), "MYWG01AA");
    const sr = await handleSubscription(req(`/s/${sub.token}?format=sr`), env, fetchImpl);
    assert.match(Buffer.from(sr.body.trim(), "base64").toString(), /^wg:\/\//,
      "SR body is base64 node list");
    assert.equal(sr.headers["content-disposition"], undefined);
    const ua = await handleSubscription(req(`/s/${sub.token}`, "Shadowrocket/2.0"), env, fetchImpl);
    assert.match(Buffer.from(ua.body.trim(), "base64").toString(), /^wg:\/\//);
  }
  assert.equal(pickFormat(new URL("https://x/s?t=1&format=hiddify"), "Shadowrocket"), "masque");
  const bad = await handleSubscription(req("/s/" + "A".repeat(43)), env, fetchImpl);
  assert.equal(bad.status, 404);
});

test("subscription: re-copy same link; terminate/delete/ban/expiry revoke 410", async () => {
  { const { fetchImpl, id, sub } = await setup();
    const again = await getSubscriptionLink(env, id, fetchImpl);
    assert.equal(again.url, sub.url);
    await terminateIssuance(env, id, fetchImpl);
    assert.equal((await handleSubscription(req(`/s/${sub.token}`), env, fetchImpl)).status, 410);
  }
  { const { fetchImpl, id, sub } = await setup();
    await deleteIssuance(env, id, fetchImpl);
    assert.equal((await getSubscription(env, sub.token, fetchImpl)).status, 410);
  }
  { const { fetchImpl, sub } = await setup();
    await setUserBan(env, userHash(999, env), true, fetchImpl);
    assert.equal((await getSubscription(env, sub.token, fetchImpl)).status, 410);
  }
  { const { fetchImpl, id, sub } = await setup();
    await setIssuanceLimit(env, id, 1, fetchImpl, Date.now() - 2 * 86_400_000);
    assert.equal((await getSubscription(env, sub.token, fetchImpl)).status, 410);
  }
});

test("combined MYWG+FPWG: one link, 2 masque + 2 wg, revoke any -> 410", async () => {
  const { fetchImpl } = fake();
  const blocks = [
    { kind: "masque", content: "#profile-title: base64:TVlXRzAxQUErRlBXRzAxQUE=\nmasque://a?key=PRIV1#MYWG01AA\nmasque://b?key=PRIV2#FPWG01AA\n" },
    { kind: "wg", content: "wg://162.159.192.1:2408?privateKey=PRIV3#MYWG01AA\nwg://162.159.192.84:1701?privateKey=PRIV4#FPWG01AA\n" },
  ];
  const ids = [];
  for (const [type, name] of [["mywg-hiddify","MYWG01AA"],["fpwg","FPWG01AA"],
      ["mywg-shadowrocket","MYWG02AA"],["fpwg-shadowrocket","FPWG02AA"]])
    ids.push(await recordIssuance(env, { type, userId: 999, endpoint: "e",
      account: acct, name, copyBlocks: blocks }, fetchImpl));
  const sub = await createSubscription(env,
    { ids, name: "MYWG01AA+FPWG01AA", type: "combined", blocks }, fetchImpl);
  for (let i = 0; i < 3; i++) {
    const h = await handleSubscription(req(`/s/${sub.token}`), env, fetchImpl);
    assert.equal(h.status, 200);
    assert.equal(h.body.match(/masque:\/\//g).length, 2);
    assert.match(h.body, /#MYWG01AA/); assert.match(h.body, /#FPWG01AA/);
    assert.equal(Buffer.from(h.headers["profile-title"].split("base64:")[1], "base64").toString(),
      "MYWG01AA+FPWG01AA");
    const sr = await handleSubscription(req(`/s/${sub.token}?format=sr`), env, fetchImpl);
    const decoded = Buffer.from(sr.body.trim(), "base64").toString();
    assert.equal(decoded.match(/wg:\/\//g).length, 2);
    assert.ok(decoded.includes("\r\n"), "CRLF joined");
  }
  assert.equal((await getSubscriptionLink(env, ids[2], fetchImpl)).url, sub.url,
    "re-copy from any of the 4 records = same combined link");
  await terminateIssuance(env, ids[3], fetchImpl);
  assert.equal((await handleSubscription(req(`/s/${sub.token}`), env, fetchImpl)).status, 410,
    "revoking one profile revokes combined link");
});
