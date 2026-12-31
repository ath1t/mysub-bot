import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { recordIssuance, deleteIssuance, deleteDeadIssuances,
  countDeadIssuances, terminateIssuance, getIssuance, adminStats,
  resolveIssuanceId } from "../lib/admin.js";
import { handleAdmin, handleUpdate } from "../lib/bot.js";

function fake() {
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  const sent = [], cfDeletes = [];
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.telegram.org")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (String(url).includes("api.cloudflareclient.com")) {
      cfDeletes.push(String(url));
      return { ok: true, status: 200, json: async () => ({}) };
    }
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) || sets.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { const n = Number(kv.get(a[0]) || 0) + 1;
        kv.set(a[0], String(n)); result = n; }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZCOUNT") result = [...(zsets.get(a[0])?.values() || [])]
        .filter((s) => s >= Number(a[1]) && (a[2] === "+inf" || s <= Number(a[2]))).length;
      else if (op === "ZREVRANGE") result = [...(zsets.get(a[0]) || new Map())]
        .sort((x, y) => y[1] - x[1]).slice(0, Number(a[2]) + 1).map(([m]) => m);
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "HGETALL") result = Object.entries(hashes.get(a[0]) || {})
        .flatMap(([k, v]) => [k, String(v)]);
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      else if (op === "SREM") result = sets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      else if (op === "SCARD") result = sets.get(a[0])?.size || 0;
      else if (op === "KEYS") result = [...kv.keys()].filter((k) => k.startsWith("mysub:reg:"));
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv, zsets, sets, sent, cfDeletes };
}
const env = { ADMIN_IDS: "111", BOT_TOKEN: "t",
  UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "tok",
  REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
const admin = { chatId: 1, userId: 111 };
const acct = { id: "dev-1", token: "tok", apiVersion: "v0a5641" };

test("delete completely: device deleted, record/name/stats removed", async () => {
  const { fetchImpl, kv, zsets, cfDeletes } = fake();
  const id = await recordIssuance(env,
    { type: "mywg-conf", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const item = JSON.parse(kv.get(`mysub:iss:${id}`));
  assert.match(item.name, /^MYWG\d{2,}[A-Z]{2}$/);

  const r = await deleteIssuance(env, item.name, fetchImpl); // by name
  assert.equal(r.ok, true);
  assert.equal(r.deviceDeleted, true);
  assert.equal(cfDeletes.length, 1);
  assert.equal(kv.has(`mysub:iss:${id}`), false);
  assert.equal(kv.has(`mysub:iss:name:${item.name}`), false);
  assert.equal(zsets.get("mysub:iss:index").has(id), false);
  assert.equal(zsets.get("mysub:iss:expiry").has(id), false);
  assert.equal(await getIssuance(env, id, fetchImpl), null);
  assert.equal(await resolveIssuanceId(env, item.name, fetchImpl), null);
  const st = await adminStats(env, fetchImpl);
  assert.equal(st.total, 0); assert.equal(st.active, 0);
  // second delete: not found, no extra CF call
  assert.equal((await deleteIssuance(env, id, fetchImpl)).reason, "not-found");
  assert.equal(cfDeletes.length, 1);
});

test("button + /delete confirm gate: nothing deleted before ✅", async () => {
  const { fetchImpl, kv, sent, cfDeletes } = fake();
  const id = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const name = JSON.parse(kv.get(`mysub:iss:${id}`)).name;

  await handleAdmin(admin, env, fetchImpl, `adm:view:${id}`);
  const flat = sent.at(-1).reply_markup.inline_keyboard.flat();
  assert.ok(flat.some((x) => x.callback_data === `adm:del:${id}` &&
    x.text.includes("Delete completely")));

  await handleAdmin(admin, env, fetchImpl, `adm:del:${id}`);
  assert.match(sent.at(-1).text, /Delete .* completely\?/);
  assert.ok(kv.has(`mysub:iss:${id}`)); assert.equal(cfDeletes.length, 0);

  await handleAdmin(admin, env, fetchImpl, `/delete ${name}`);
  assert.match(sent.at(-1).text, /Irreversible/);
  assert.ok(kv.has(`mysub:iss:${id}`)); assert.equal(cfDeletes.length, 0);

  await handleAdmin(admin, env, fetchImpl, `adm:delok:${id}`);
  assert.match(sent.at(-1).text, /Deleted .* completely/);
  assert.equal(kv.has(`mysub:iss:${id}`), false);
  assert.equal(cfDeletes.length, 1);
});

test("cleanup deletes terminated/expired only, active untouched", async () => {
  const { fetchImpl, kv, sent } = fake();
  const a = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const b = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const c = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  await terminateIssuance(env, b, fetchImpl);
  await terminateIssuance(env, c, fetchImpl, { reason: "expired" });

  assert.equal(await countDeadIssuances(env, fetchImpl), 2);
  await handleAdmin(admin, env, fetchImpl, "adm:cleanup");
  assert.match(sent.at(-1).text, /Delete 2 terminated\/expired/);
  assert.ok(kv.has(`mysub:iss:${b}`)); // confirm gate

  await handleAdmin(admin, env, fetchImpl, "adm:cleanupok");
  assert.match(sent.at(-1).text, /Deleted 2 terminated\/expired/);
  assert.equal(kv.has(`mysub:iss:${b}`), false);
  assert.equal(kv.has(`mysub:iss:${c}`), false);
  assert.ok(kv.has(`mysub:iss:${a}`)); // active untouched
  const st = await adminStats(env, fetchImpl);
  assert.equal(st.total, 1); assert.equal(st.active, 1);
  assert.equal(st.terminated, 0); assert.equal(st.expired, 0);
  assert.deepEqual(await deleteDeadIssuances(env, fetchImpl),
    { ok: true, deleted: 0, failed: 0 });
});

test("non-admin delete gets only \"Only admin has access\", record untouched", async () => {
  const { fetchImpl, kv, sent, cfDeletes } = fake();
  const id = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const before = sent.length;
  const handled = await handleUpdate(
    { message: { chat: { id: 9, type: "private" }, from: { id: 999 },
      text: `/delete ${id}` } }, env, fetchImpl);
  assert.equal(handled, true);
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).text, "Only admin has access");
  assert.ok(kv.has(`mysub:iss:${id}`));
  assert.equal(cfDeletes.length, 0);
  assert.equal(await handleAdmin({ chatId: 9, userId: 999 }, env, fetchImpl,
    `adm:delok:${id}`), null);
  assert.ok(kv.has(`mysub:iss:${id}`));
});
