import { test } from "node:test";
import assert from "node:assert/strict";
import { handleUpdate } from "../lib/bot.js";
import { recordIssuance, listIssuancesByOwner, issuanceOwnerKind } from "../lib/admin.js";

const env = { BOT_TOKEN: "TEST", ADMIN_IDS: "42",
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };
const msg = (id, text) => ({ message: { chat: { id: 7, type: "private" }, from: { id }, text } });
const cb = (id, data) => ({ callback_query: { id: "q", data, from: { id },
  message: { chat: { id: 7, type: "private" }, message_id: 5 } } });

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

    // Admin overview: both sections + counts
    await handleUpdate(cb(42, "adm:list"), env, fetchImpl);
    let last = calls.at(-1)[1];
    assert.match(last.text, /Admin Keys/); assert.match(last.text, /Non-admin Keys/);
    assert.match(last.text, /2<\/b> active · 2 total/);
    let kb = JSON.stringify(last.reply_markup);
    assert.ok(kb.includes("adm:list:admin:0") && kb.includes("adm:list:user:0"));

    // Admin section: only admin keys
    await handleUpdate(cb(42, "adm:list:admin:0"), env, fetchImpl);
    last = calls.at(-1)[1]; kb = JSON.stringify(last.reply_markup);
    assert.match(last.text, /🛠 Admin Keys/);
    assert.ok(kb.includes(a1) && kb.includes(a2));
    assert.ok(!kb.includes(u1) && !kb.includes(u2));

    // Non-admin section: only non-admin keys
    await handleUpdate(cb(42, "adm:list:user:0"), env, fetchImpl);
    last = calls.at(-1)[1]; kb = JSON.stringify(last.reply_markup);
    assert.match(last.text, /👤 Non-admin Keys/);
    assert.ok(kb.includes(u1) && kb.includes(u2));
    assert.ok(!kb.includes(a1) && !kb.includes(a2));

    // Detail shows owner
    await handleUpdate(cb(42, `adm:view:${u1}`), env, fetchImpl);
    assert.match(calls.at(-1)[1].text, /Owner\s+👤 non-admin/);
    await handleUpdate(cb(42, `adm:view:${a1}`), env, fetchImpl);
    assert.match(calls.at(-1)[1].text, /Owner\s+🛠 admin/);

    // Non-admin: own only; section callbacks warn only
    await handleUpdate(msg(99, "/keys"), env, fetchImpl);
    last = calls.at(-1)[1]; kb = JSON.stringify(last.reply_markup);
    assert.ok(kb.includes(u1));
    assert.ok(!kb.includes(a1) && !kb.includes(u2));
    for (const data of ["adm:list:admin:0", "adm:list:user:0"]) {
      const before = calls.length;
      await handleUpdate(cb(99, data), env, fetchImpl);
      const fresh = calls.slice(before);
      assert.equal(fresh.length, 1, data);
      assert.equal(fresh[0][1].text, "Only admin has access", data);
    }
  }
});
