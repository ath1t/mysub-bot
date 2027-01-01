import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { handleApp } from "../lib/app.js";
import { mainMenu } from "../lib/bot.js";
import { claimMonthly, releaseMonthly, extraCredits } from "../lib/ratelimit.js";
import { BUY_MORE_URL } from "../lib/buy.js";

const env = { BOT_TOKEN: "t", ADMIN_IDS: "42", WEBHOOK_SECRET: "s",
  UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "rt",
  REGISTRY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
function initData(id, username) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "T", username }) });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}
function fakeRedis() {
  const kv = new Map(), z = new Map(), sent = [];
  const run = ([cmd, ...a]) => {
    switch (cmd) {
      case "GET": return kv.get(a[0]) ?? null;
      case "SET": if (a.includes("NX") && kv.has(a[0])) return null;
        kv.set(a[0], a[1]); return "OK";
      case "DEL": { const n = a.filter((k) => kv.delete(k) | z.delete(k)).length; return n; }
      case "INCR": { const v = (Number(kv.get(a[0])) || 0) + 1; kv.set(a[0], String(v)); return v; }
      case "DECR": { const v = (Number(kv.get(a[0])) || 0) - 1; kv.set(a[0], String(v)); return v; }
      case "PTTL": return 1000;
      case "ZADD": if (!z.has(a[0])) z.set(a[0], new Map());
        z.get(a[0]).set(a[2], a[1]); return 1;
      case "ZREVRANGE": return [...(z.get(a[0]) || new Map()).entries()]
        .sort((x, y) => y[1] - x[1]).map(([id]) => id);
      case "ZRANGE": return [...(z.get(a[0]) || new Map()).entries()]
        .sort((x, y) => x[1] - y[1]).map(([id]) => id);
      case "ZREM": return z.get(a[0])?.delete(a[1]) ? 1 : 0;
      default: return null;
    } };
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.telegram.org")) {
      sent.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({}) }; }
    const cmds = JSON.parse(opts.body);
    return { ok: true, json: async () => cmds.map((c) => ({ result: run(c) })) };
  };
  return { kv, sent, fetchImpl };
}

test("buy more: request -> admin approve +1 credit -> generate bypass, decline, notify", async () => {
  const { kv, sent, fetchImpl } = fakeRedis();
  const user = initData(7, "buyer"), admin = initData(42);
  // monthly used first
  assert.equal((await claimMonthly(7, env, fetchImpl)).via, "monthly");
  assert.equal((await claimMonthly(7, env, fetchImpl)).ok, false);
  // request + dedupe
  let r = await handleApp(env, { action: "request-extra", initData: user }, fetchImpl);
  assert.equal(r.json.ok, true); assert.equal(r.json.buyMore, BUY_MORE_URL);
  const id = r.json.request.id;
  r = await handleApp(env, { action: "request-extra", initData: user }, fetchImpl);
  assert.equal(r.json.duplicate, true);
  // non-admin cannot decide/list
  for (const action of ["admin-requests", "admin-request-decide"]) {
    r = await handleApp(env, { action, initData: user, id, decision: "approve" }, fetchImpl);
    assert.equal(r.status, 403); assert.equal(r.json.error, "Only admin has access");
  }
  // admin sees + approves
  r = await handleApp(env, { action: "admin-requests", initData: admin }, fetchImpl);
  assert.equal(r.json.requests[0].status, "pending");
  assert.equal(r.json.requests[0].username, "buyer");
  r = await handleApp(env, { action: "admin-request-decide", initData: admin, id, decision: "approve" }, fetchImpl);
  assert.equal(r.json.ok, true); assert.equal(r.json.credits, 1);
  assert.match(sent.at(-1).text, /approved/);
  assert.equal(sent.at(-1).chat_id, "7");
  // credit bypasses monthly, consumed once, release restores
  const c = await claimMonthly(7, env, fetchImpl);
  assert.deepEqual([c.ok, c.via], [true, "extra"]);
  assert.equal(await extraCredits(7, env, fetchImpl), 0);
  await releaseMonthly(7, env, fetchImpl, "extra");
  assert.equal(await extraCredits(7, env, fetchImpl), 1);
  assert.equal((await claimMonthly(7, env, fetchImpl)).via, "extra");
  assert.equal((await claimMonthly(7, env, fetchImpl)).ok, false);
  // decide again refused
  r = await handleApp(env, { action: "admin-request-decide", initData: admin, id, decision: "approve" }, fetchImpl);
  assert.equal(r.json.ok, false);
  // decline path (new user)
  r = await handleApp(env, { action: "request-extra", initData: initData(8) }, fetchImpl);
  const id2 = r.json.request.id;
  r = await handleApp(env, { action: "admin-request-decide", initData: admin, id: id2, decision: "decline" }, fetchImpl);
  assert.equal(r.json.ok, true); assert.match(sent.at(-1).text, /declined/);
  assert.equal(await extraCredits(8, env, fetchImpl), 0);
  // no raw user id stored plaintext in request record
  assert.ok(![...kv.values()].join(" ").includes('"enc":"7"'));
});

test("admin delete key request + clear history, non-admin denied", async () => {
  const { kv, fetchImpl } = fakeRedis();
  const user = initData(7, "buyer"), admin = initData(42);
  let r = await handleApp(env, { action: "request-extra", initData: user }, fetchImpl);
  const id = r.json.request.id;
  r = await handleApp(env, { action: "request-extra", initData: initData(8) }, fetchImpl);
  const id2 = r.json.request.id;
  // non-admin cannot delete/clear
  for (const action of ["admin-request-delete", "admin-requests-clear"]) {
    r = await handleApp(env, { action, initData: user, id }, fetchImpl);
    assert.equal(r.status, 403); assert.equal(r.json.error, "Only admin has access");
  }
  // delete pending one: gone from history, user can re-request
  r = await handleApp(env, { action: "admin-request-delete", initData: admin, id }, fetchImpl);
  assert.equal(r.json.ok, true); assert.equal(r.json.deleted, id);
  r = await handleApp(env, { action: "admin-requests", initData: admin }, fetchImpl);
  assert.deepEqual(r.json.requests.map((x) => x.id), [id2]);
  r = await handleApp(env, { action: "request-extra", initData: user }, fetchImpl);
  assert.equal(r.json.ok, true); assert.notEqual(r.json.request.id, id);
  assert.equal(r.json.duplicate, false);
  // delete missing -> 404; bad id -> 404
  r = await handleApp(env, { action: "admin-request-delete", initData: admin, id }, fetchImpl);
  assert.equal(r.status, 404);
  r = await handleApp(env, { action: "admin-request-delete", initData: admin, id: "../x" }, fetchImpl);
  assert.equal(r.status, 404);
  // clear history: all gone incl pending pointers, credits untouched
  r = await handleApp(env, { action: "admin-requests-clear", initData: admin }, fetchImpl);
  assert.equal(r.json.ok, true); assert.equal(r.json.deleted, 2);
  r = await handleApp(env, { action: "admin-requests", initData: admin }, fetchImpl);
  assert.deepEqual(r.json.requests, []);
  assert.ok(![...kv.keys()].some((k) => k.startsWith("mysub:req:")));
  r = await handleApp(env, { action: "request-extra", initData: user }, fetchImpl);
  assert.equal(r.json.ok, true); assert.equal(r.json.duplicate, false);
  // clear again (1 present) then empty clear ok
  r = await handleApp(env, { action: "admin-requests-clear", initData: admin }, fetchImpl);
  assert.equal(r.json.deleted, 1);
  r = await handleApp(env, { action: "admin-requests-clear", initData: admin }, fetchImpl);
  assert.deepEqual([r.json.ok, r.json.deleted], [true, 0]);
});

test("buy more UI: app only, admin requests, chat launcher has no Buy More", async () => {
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  for (const s of ["Buy More", "https://t.me/user_8372602610", "Request extra key",
    "Key requests", "Approve +1 key", "Decline", "request-extra", "admin-request-decide",
    "Clear history", "admin-request-delete", "admin-requests-clear", "confirmAsync"])
    assert.ok(html.includes(s), s);
  const userFlat = mainMenu(false).inline_keyboard.flat();
  assert.deepEqual(userFlat.map(b=>b.text), []);
  assert.equal(mainMenu(true).inline_keyboard.flat().length, 0);
});
