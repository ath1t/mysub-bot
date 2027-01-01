import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleUpdate, handleAdmin } from "../lib/bot.js";
import { handleApp } from "../lib/app.js";
import { recordIssuance, listIssuancesByOwner, issuanceOwnerKind } from "../lib/admin.js";

const env = { BOT_TOKEN: "TEST", ADMIN_IDS: "42",
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };
const msg = (id, text) => ({ message: { chat: { id: 7, type: "private" }, from: { id }, text } });
const cb = (id, data) => ({ callback_query: { id: "q", data, from: { id },
  message: { chat: { id: 7, type: "private" }, message_id: 5 } } });
function initData(id) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "T" }) });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}

function fakeAll() {
  const kv = new Map(), zsets = new Map(), calls = [];
  const fetchImpl = async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : null;
    if (String(url).includes("api.telegram.org")) {
      calls.push([url, body]);
      return { ok: true, json: async () => ({ ok: true, result: { message_id: 9 } }) };
    }
    const out = body.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { result = Number(kv.get(a[0]) || 0) + 1; kv.set(a[0], String(result)); }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], a[1]); result = 1; }
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "HINCRBY") result = 1;
      else if (op === "SISMEMBER") result = 0;
      else if (op === "HGETALL") result = [];
      else if (op === "ZCARD") result = 0;
      else if (op === "SCARD") result = 0;
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, calls };
}

test("separate admin / non-admin keys: counts, lists, isolation (x3)", async () => {
  for (let round = 0; round < 3; round++) {
    const { fetchImpl, calls } = fakeAll();
    const a1 = await recordIssuance(env, { type: "mywg-hiddify", userId: 42, endpoint: "m" }, fetchImpl);
    const a2 = await recordIssuance(env, { type: "fpwg-hiddify", userId: 42, endpoint: "m" }, fetchImpl);
    const u1 = await recordIssuance(env, { type: "mywg-hiddify", userId: 99, endpoint: "m" }, fetchImpl);
    const u2 = await recordIssuance(env, { type: "fpwg-hiddify", userId: 123, endpoint: "m" }, fetchImpl);

    const split = await listIssuancesByOwner(env, "admin", fetchImpl, 5, 0);
    assert.deepEqual(split.counts, { admin: { total: 2, active: 2 }, user: { total: 2, active: 2 } });
    assert.deepEqual(split.rows.map((r) => r.id).sort(), [a1, a2].sort());
    assert.equal(issuanceOwnerKind(split.rows[0], env), "admin");
    const userSplit = await listIssuancesByOwner(env, "user", fetchImpl, 5, 0);
    assert.deepEqual(userSplit.rows.map((r) => r.id).sort(), [u1, u2].sort());

    // App admin sections: counts + that section only
    for (const [owner, ids, other] of [["admin", [a1, a2], [u1, u2]],
        ["user", [u1, u2], [a1, a2]]]) {
      const r = await handleApp(env,
        { action: "keys", owner, initData: initData(42) }, fetchImpl);
      assert.equal(r.status, 200, owner); assert.equal(r.json.admin, true);
      assert.deepEqual(r.json.counts,
        { admin: { total: 2, active: 2 }, user: { total: 2, active: 2 } });
      assert.deepEqual(r.json.keys.map((k) => k.id).sort(), [...ids].sort(), owner);
      assert.ok(r.json.keys.every((k) => k.owner === owner), owner);
      assert.ok(!other.some((id) => JSON.stringify(r.json.keys).includes(id)), owner);
    }
    // App keys without owner (admin): own keys + counts for section tabs
    const own = await handleApp(env, { action: "keys", initData: initData(42) }, fetchImpl);
    assert.deepEqual(own.json.keys.map((k) => k.id).sort(), [a1, a2].sort());
    assert.deepEqual(own.json.counts,
      { admin: { total: 2, active: 2 }, user: { total: 2, active: 2 } });

    // Internal admin detail still shows owner
    await handleAdmin({ chatId: 7, userId: 42 }, env, fetchImpl, `adm:view:${u1}`);
    assert.match(calls.at(-1)[1].text, /Owner\s+👤 non-admin/);
    await handleAdmin({ chatId: 7, userId: 42 }, env, fetchImpl, `adm:view:${a1}`);
    assert.match(calls.at(-1)[1].text, /Owner\s+🛠 admin/);
    // Internal section lists still isolated
    await handleAdmin({ chatId: 7, userId: 42 }, env, fetchImpl, "adm:list");
    assert.match(calls.at(-1)[1].text, /Admin Keys/);
    assert.match(calls.at(-1)[1].text, /Non-admin Keys/);

    // Non-admin app: own only; owner= section request ignored
    const mine = await handleApp(env,
      { action: "keys", owner: "admin", initData: initData(99) }, fetchImpl);
    assert.deepEqual(mine.json.keys.map((k) => k.id), [u1]);
    // Chat: section callbacks + /keys warn only, Open App button
    for (const data of ["adm:list:admin:0", "adm:list:user:0", "adm:list"]) {
      const before = calls.length;
      await handleUpdate(cb(99, data), env, fetchImpl);
      const fresh = calls.slice(before);
      assert.equal(fresh.length, 2, data);
      assert.equal(fresh[0][1].text, "Only admin has access", data);
      assert.equal(fresh[1][1].text, "Only admin has access", data);
      assert.deepEqual(fresh[1][1].reply_markup.inline_keyboard.flat()
        .map((b) => b.text), [">_ Open MySub App", "Buy More"], data);
    }
    await handleUpdate(msg(99, "/keys"), env, fetchImpl);
    assert.equal(calls.at(-1)[1].text, "Only admin has access");
  }
});
