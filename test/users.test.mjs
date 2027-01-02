import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { handleApp } from "../lib/app.js";
import { recordIssuance, userHash } from "../lib/admin.js";
import { createKeyRequest } from "../lib/buy.js";

const env = { BOT_TOKEN: "123:TEST", ADMIN_IDS: "42", WEBHOOK_SECRET: "s3cret",
  REGISTRY_ENCRYPTION_KEY: "ab".repeat(32),
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "t" };
function initData(id, name = "T", username) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: name, username }) });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}
function fake() {
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  const fetchImpl = async (url, opts = {}) => {
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => { let result = null;
      if (op === "SET") { if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; } }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { result = Number(kv.get(a[0]) || 0) + 1; kv.set(a[0], String(result)); }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "ZREVRANGE") result = [...(zsets.get(a[0]) || new Map())]
        .sort((x, y) => y[1] - x[1]).slice(Number(a[1]), Number(a[2]) + 1).map(([m]) => m);
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "HSET") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        hashes.get(a[0])[a[1]] = a[2]; result = 1; }
      else if (op === "HGET") result = hashes.get(a[0])?.[a[1]] ?? null;
      else if (op === "HGETALL") result = Object.entries(hashes.get(a[0]) || {})
        .flatMap(([k, v]) => [k, String(v)]);
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      else if (op === "SREM") result = sets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      else if (op === "SMEMBERS") result = [...(sets.get(a[0]) || [])];
      else if (op === "SCARD") result = sets.get(a[0])?.size || 0;
      else if (op === "EXPIRE") result = 1;
      return { result }; });
    return { ok: true, json: async () => out };
  };
  return { kv, sets, fetchImpl };
}

test("user management: list/detail/ban/grant/reset/delete-keys, non-admin denied", async () => {
  for (let round = 0; round < 3; round++) {
    const { kv, fetchImpl } = fake();
    // user opens app (profile touched), generates a key, requests extra
    await handleApp(env, { action: "me", initData: initData(7, "Aye", "aye_mm") }, fetchImpl);
    const keyId = await recordIssuance(env,
      { type: "combined", userId: 7, endpoint: "162.159.198.2:443" }, fetchImpl);
    assert.ok(keyId);
    await createKeyRequest(env, { id: 7, first_name: "Aye", username: "aye_mm" }, fetchImpl);
    kv.set(`mysub:reg:user:${userHash(7, env)}:month`, String(Date.now()));
    // non-admin denied everywhere
    for (const action of ["admin-users", "admin-user", "admin-user-action"]) {
      const r = await handleApp(env,
        { action, initData: initData(7), hash: userHash(7, env), op: "ban" }, fetchImpl);
      assert.equal(r.status, 403); assert.equal(r.json.error, "Only admin has access");
    }
    const adm = initData(42, "Thio");
    const list = await handleApp(env, { action: "admin-users", initData: adm }, fetchImpl);
    assert.equal(list.status, 200);
    const u = list.json.users.find((x) => x.hash === userHash(7, env));
    assert.deepEqual([u.name, u.username, u.keys, u.activeKeys, u.requests,
      u.pendingRequests, u.banned], ["Aye", "aye_mm", 1, 1, 1, 1, false]);
    assert.ok(u.monthlyNextAt > Date.now());
    const detail = await handleApp(env,
      { action: "admin-user", initData: adm, hash: u.hash }, fetchImpl);
    assert.equal(detail.json.keys.length, 1);
    assert.equal(detail.json.requests.length, 1);
    const act = (op) => handleApp(env,
      { action: "admin-user-action", initData: adm, hash: u.hash, op }, fetchImpl);
    assert.equal((await act("grant")).json.credits, 1);
    assert.equal((await act("reset")).status, 200);
    assert.equal(kv.has(`mysub:reg:user:${u.hash}:month`), false);
    assert.equal((await act("ban")).json.banned, true);
    assert.equal((await act("unban")).json.banned, false);
    const del = await act("delete-keys");
    assert.deepEqual([del.status, del.json.deleted], [200, 1]);
    const after = await handleApp(env, { action: "admin-users", initData: adm }, fetchImpl);
    assert.equal(after.json.users.find((x) => x.hash === u.hash).keys, 0);
    assert.equal((await act("nope")).status, 400);
  }
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  for (const s of ["<h2>Users</h2>", "admin-users", "admin-user-action",
    "View keys/requests", "Grant +1 credit", "Reset limit", "Delete keys"])
    assert.ok(html.includes(s), s);
});
