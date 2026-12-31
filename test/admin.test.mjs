import { test } from "node:test";
import assert from "node:assert/strict";
import { isAdmin, parseAdminIds, recordIssuance, generationGate,
  terminateIssuance, setService, adminStats, userHash } from "../lib/admin.js";
import { handleAdmin } from "../lib/bot.js";

// In-memory fake Upstash pipeline.
function fakeRedis() {
  const kv = new Map(), hashes = new Map(), sets = new Map(), zsets = new Map();
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("api.telegram.org")) {
      fakeRedis.sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ ok: true }) };
    }
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") { kv.set(a[0], a[1]); result = "OK"; }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") { result = kv.delete(a[0]) || sets.delete(a[0]) ? 1 : 0; }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], a[1]); result = 1; }
      else if (op === "ZCOUNT") result = [...(zsets.get(a[0])?.values() || [])]
        .filter((s) => s >= Number(a[1])).length;
      else if (op === "ZREVRANGE") result = [...(zsets.get(a[0]) || new Map())]
        .sort((x, y) => y[1] - x[1]).slice(0, Number(a[2]) + 1).map(([m]) => m);
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "HGETALL") result = Object.entries(hashes.get(a[0]) || {})
        .flatMap(([k, v]) => [k, String(v)]);
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      else if (op === "SREM") { result = sets.get(a[0])?.delete(a[1]) ? 1 : 0; }
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      else if (op === "SCARD") result = sets.get(a[0])?.size || 0;
      else if (op === "KEYS") result = [...kv.keys()].filter((k) => k.startsWith("mysub:reg:"));
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  fakeRedis.sent = [];
  return { fetchImpl, kv, sets };
}
const env = { ADMIN_IDS: "111, 222", UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "t", WEBHOOK_SECRET: "s", BOT_TOKEN: "b" };

test("admin gate fail-closed", () => {
  assert.equal(isAdmin(111, env), true);
  assert.equal(isAdmin(999, env), false);
  assert.equal(isAdmin(111, {}), false);
  assert.equal(parseAdminIds({ ADMIN_IDS: "x,12" }).size, 1);
});

test("non-admin gets no panel (null -> generic)", async () => {
  const { fetchImpl } = fakeRedis();
  assert.equal(await handleAdmin({ chatId: 1, userId: 999 }, env, fetchImpl, "/admin"), null);
});

test("registry records hashed user, no key material; terminate bans reissue", async () => {
  const { fetchImpl, kv } = fakeRedis();
  const id = await recordIssuance(env, { type: "cfwg", userId: 555, endpoint: "162.159.192.1:2408" }, fetchImpl);
  assert.match(id, /^[0-9a-f]{8}$/);
  const stored = kv.get(`mysub:iss:${id}`);
  assert.ok(!stored.includes("555") || stored.includes(userHash(555, env)));
  assert.ok(!/PrivateKey|token/i.test(stored));
  assert.equal((await generationGate(env, "cfwg", 555, fetchImpl)).ok, true);
  const r = await terminateIssuance(env, id, fetchImpl);
  assert.equal(r.ok, true);
  assert.equal((await generationGate(env, "cfwg", 555, fetchImpl)).reason, "banned");
  assert.equal((await terminateIssuance(env, id, fetchImpl)).already, true);
  const st = await adminStats(env, fetchImpl);
  assert.equal(st.total, 1); assert.equal(st.terminated, 1); assert.equal(st.active, 0);
});

test("service toggle blocks generation", async () => {
  const { fetchImpl } = fakeRedis();
  await setService(env, "mywg", false, fetchImpl);
  assert.equal((await generationGate(env, "mywg", 1, fetchImpl)).reason, "off");
  assert.equal((await generationGate(env, "cfwg", 1, fetchImpl)).ok, true);
  await setService(env, "global", false, fetchImpl);
  assert.equal((await generationGate(env, "cfwg", 1, fetchImpl)).reason, "off");
});

test("admin panel renders stats for admin", async () => {
  const { fetchImpl } = fakeRedis();
  assert.equal(await handleAdmin({ chatId: 1, userId: 111 }, env, fetchImpl, "/admin"), true);
  assert.match(fakeRedis.sent.at(-1).text, /Admin panel/);
  assert.match(fakeRedis.sent.at(-1).text, /Active keys/);
});

test("one-by-one: /keys buttons, confirm, terminate one leaves others", async () => {
  const { fetchImpl, kv } = fakeRedis();
  const a = await recordIssuance(env, { type: "cfwg", userId: 555, endpoint: "162.159.192.1:2408" }, fetchImpl, 1000);
  const b = await recordIssuance(env, { type: "mywg-conf", userId: 777, endpoint: "162.159.193.2:2408" }, fetchImpl, 2000);
  const admin = { chatId: 1, userId: 111 };

  assert.equal(await handleAdmin(admin, env, fetchImpl, "/keys"), true);
  assert.match(fakeRedis.sent.at(-1).text, /Non-admin Keys/); // separated
  assert.equal(await handleAdmin(admin, env, fetchImpl, "adm:list:user:0"), true);
  const list = fakeRedis.sent.at(-1);
  const flat = list.reply_markup.inline_keyboard.flat();
  for (const id of [a, b]) {
    assert.ok(flat.some((x) => x.callback_data === `adm:view:${id}`), `view ${id}`);
    assert.ok(flat.some((x) => x.callback_data === `adm:term:${id}`), `term ${id}`);
    assert.ok(!flat.some((x) => x.callback_data === `adm:ban:${id}`), "ban lives in detail, not list");
  }
  assert.ok(flat.every((x) => Buffer.byteLength(x.callback_data) <= 64));

  // Detail view
  await handleAdmin(admin, env, fetchImpl, `adm:view:${a}`);
  assert.match(fakeRedis.sent.at(-1).text, /Type/);
  assert.match(fakeRedis.sent.at(-1).text, /162\.159\.192\.1:2408/);
  assert.match(fakeRedis.sent.at(-1).text, /active/);

  // Confirm step must not terminate yet
  await handleAdmin(admin, env, fetchImpl, `adm:term:${a}`);
  assert.match(fakeRedis.sent.at(-1).text, /Terminate/);
  assert.ok(fakeRedis.sent.at(-1).reply_markup.inline_keyboard.flat()
    .some((x) => x.callback_data === `adm:termok:${a}`));
  assert.equal(JSON.parse(kv.get(`mysub:iss:${a}`)).status, "active");

  // Confirmed: only a terminated, b untouched, a's user banned, b's not
  await handleAdmin(admin, env, fetchImpl, `adm:termok:${a}`);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${a}`)).status, "terminated");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${b}`)).status, "active");
  assert.equal((await generationGate(env, "cfwg", 555, fetchImpl)).reason, "banned");
  assert.equal((await generationGate(env, "cfwg", 777, fetchImpl)).ok, true);

  // Non-admin callback: gated, no state change
  assert.equal(await handleAdmin({ chatId: 1, userId: 999 }, env, fetchImpl, `adm:termok:${b}`), null);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${b}`)).status, "active");
});

test("one-by-one: ban/unban user without changing issuance status", async () => {
  const { fetchImpl, kv } = fakeRedis();
  const id = await recordIssuance(env, { type: "cfwg", userId: 888, endpoint: "e:2408" }, fetchImpl);
  const admin = { chatId: 1, userId: 111 };
  await handleAdmin(admin, env, fetchImpl, `adm:ban:${id}`);
  assert.equal((await generationGate(env, "cfwg", 888, fetchImpl)).reason, "banned");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).status, "active");
  // Detail now offers Unban for that key
  await handleAdmin(admin, env, fetchImpl, `adm:view:${id}`);
  assert.ok(fakeRedis.sent.at(-1).reply_markup.inline_keyboard.flat()
    .some((x) => x.callback_data === `adm:uban:${id}`));
  await handleAdmin(admin, env, fetchImpl, `adm:uban:${id}`);
  assert.equal((await generationGate(env, "cfwg", 888, fetchImpl)).ok, true);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).status, "active");
  // Malformed callback id: no crash, no panel action
  assert.equal(await handleAdmin(admin, env, fetchImpl, "adm:termok:zzzz"), true);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).status, "active");
});
