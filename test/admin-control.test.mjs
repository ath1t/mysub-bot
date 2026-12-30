import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { recordIssuance, setIssuanceLimit, extendIssuance, getIssuance,
  generationGate, setService } from "../lib/admin.js";
import { handleAdmin } from "../lib/bot.js";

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
      if (op === "SET") { kv.set(a[0], a[1]); result = "OK"; }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) || sets.delete(a[0]) ? 1 : 0;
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
const env = { ADMIN_IDS: "111", UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "x", WEBHOOK_SECRET: "s", BOT_TOKEN: "b",
  REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
const admin = { chatId: 1, userId: 111 };
const acct = { id: "dev-1", token: "tok", apiVersion: "v0a5641" };
const DAY = 86_400_000;

test("per-key limit/unlimit/extend via functions + queue sync", async () => {
  const { fetchImpl, kv, zsets } = fake();
  const id = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl, 0);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at, 30 * DAY);

  let r = await setIssuanceLimit(env, id, 7, fetchImpl, 1000);
  assert.equal(r.ok, true); assert.equal(r.enforceable, true);
  assert.equal(r.expires_at, 1000 + 7 * DAY);
  assert.equal(zsets.get("mysub:iss:expiry").get(id), 1000 + 7 * DAY);

  r = await extendIssuance(env, id, 30, fetchImpl, 2000);
  assert.equal(r.expires_at, 1000 + 37 * DAY); // from current expiry, not now

  r = await setIssuanceLimit(env, id, null, fetchImpl, 3000);
  assert.equal(r.ok, true); assert.equal(r.expires_at, null);
  assert.equal(zsets.get("mysub:iss:expiry").has(id), false);

  r = await extendIssuance(env, id, 30, fetchImpl, 4000); // unlimited -> limited
  assert.equal(r.expires_at, 4000 + 30 * DAY);

  assert.equal((await setIssuanceLimit(env, id, 0, fetchImpl)).reason, "bad-days");
  assert.equal((await setIssuanceLimit(env, "deadbeef", 7, fetchImpl)).reason, "not-found");
});

test("detail buttons + limit/unlimit/extend/expire-now callbacks", async () => {
  const { fetchImpl, kv, sent, cfDeletes } = fake();
  const id = await recordIssuance(env,
    { type: "mywg-conf", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  await handleAdmin(admin, env, fetchImpl, `adm:view:${id}`);
  assert.ok(sent.at(-1).reply_markup.inline_keyboard.flat()
    .some((x) => x.callback_data === `adm:limits:${id}`), "limits submenu");
  await handleAdmin(admin, env, fetchImpl, `adm:limits:${id}`);
  const flat = sent.at(-1).reply_markup.inline_keyboard.flat();
  for (const cb of [`adm:lim:${id}:1`, `adm:lim:${id}:7`, `adm:lim:${id}:30`,
      `adm:lim:${id}:90`, `adm:unlim:${id}`, `adm:ext:${id}`, `adm:expnow:${id}`])
    assert.ok(flat.some((x) => x.callback_data === cb), cb);
  assert.ok(flat.every((x) => Buffer.byteLength(x.callback_data || "") <= 64));

  const before = Date.now();
  await handleAdmin(admin, env, fetchImpl, `adm:lim:${id}:1`);
  assert.match(sent.at(-1).text, /limited to/);
  const exp1 = JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at;
  assert.ok(exp1 >= before + DAY && exp1 <= Date.now() + DAY + 1000);

  await handleAdmin(admin, env, fetchImpl, `adm:unlim:${id}`);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at, null);

  await handleAdmin(admin, env, fetchImpl, `adm:ext:${id}`);
  assert.ok(JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at > Date.now() + 29 * DAY);

  // Expire now: confirm first, no deletion yet
  await handleAdmin(admin, env, fetchImpl, `adm:expnow:${id}`);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).status, "active");
  assert.equal(cfDeletes.length, 0);
  await handleAdmin(admin, env, fetchImpl, `adm:expok:${id}`);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).status, "expired");
  assert.equal(cfDeletes.length, 1);
  // Expire does not ban; limiting a dead key refused
  assert.equal((await generationGate(env, "cfwg", 111, fetchImpl)).ok, true);
  assert.equal((await setIssuanceLimit(env, id, 7, fetchImpl)).reason, "not-active");
});

test("/limit and /unlimit commands", async () => {
  const { fetchImpl, kv, sent } = fake();
  const id = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  await handleAdmin(admin, env, fetchImpl, `/limit ${id} 90`);
  assert.match(sent.at(-1).text, /90 day/);
  await handleAdmin(admin, env, fetchImpl, `/limit ${id} unlimited`);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at, null);
  await handleAdmin(admin, env, fetchImpl, `/limit ${id} 7`);
  await handleAdmin(admin, env, fetchImpl, `/unlimit ${id}`);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at, null);
  await handleAdmin(admin, env, fetchImpl, "/limit nope 7");
  assert.match(sent.at(-1).text, /Usage/);
});

test("settings view: toggle + default-expiry buttons flip state", async () => {
  const { fetchImpl, kv, sent } = fake();
  await handleAdmin(admin, env, fetchImpl, "adm:settings");
  let flat = sent.at(-1).reply_markup.inline_keyboard.flat();
  for (const cb of ["adm:tog:global", "adm:tog:mywg",
      "adm:setexp:0", "adm:setexp:30"])
    assert.ok(flat.some((x) => x.callback_data === cb), cb);
  assert.match(sent.at(-1).text, /Settings/);
  assert.match(sent.at(-1).text, /Admin unlimited/);

  await handleAdmin(admin, env, fetchImpl, "adm:tog:mywg"); // on -> off
  assert.equal(kv.get("mysub:svc:mywg"), "off");
  assert.match(sent.at(-1).text, /mywg 🔴/);
  await handleAdmin(admin, env, fetchImpl, "adm:tog:mywg"); // off -> on
  assert.equal(kv.get("mysub:svc:mywg"), "on");

  await handleAdmin(admin, env, fetchImpl, "adm:setexp:7");
  assert.equal(kv.get("mysub:expiry:days"), "7");
  assert.match(sent.at(-1).text, /7 day\(s\) for new keys/);
});

test("admin full access: banned + toggles off do not block admin actions", async () => {
  const { fetchImpl, kv, sent } = fake();
  const id = await recordIssuance(env,
    { type: "cfwg", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  await setService(env, "global", false, fetchImpl);
  await handleAdmin(admin, env, fetchImpl, `adm:ban:${id}`); // ban self
  // Admin actions still work: limit, unban, toggle, reset
  await handleAdmin(admin, env, fetchImpl, `/limit ${id} 1`);
  assert.match(sent.at(-1).text, /limited to/);
  await handleAdmin(admin, env, fetchImpl, `adm:uban:${id}`);
  assert.match(sent.at(-1).text, /unbanned/);
  await handleAdmin(admin, env, fetchImpl, "adm:tog:global");
  assert.equal(kv.get("mysub:svc:global"), "on");
  await handleAdmin(admin, env, fetchImpl, "adm:reset");
  assert.match(sent.at(-1).text, /reset/);
  // Non-admin: no panel at all
  assert.equal(await handleAdmin({ chatId: 1, userId: 999 }, env, fetchImpl,
    `/unlimit ${id}`), null);
  assert.equal(await handleAdmin({ chatId: 1, userId: 999 }, env, fetchImpl,
    "adm:tog:global"), null);
});
