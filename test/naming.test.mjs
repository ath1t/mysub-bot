import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateIssuanceName, formatIssuanceName, recordIssuance,
  resolveIssuanceId, getIssuance, listRecent, ISSUANCE_NAME_RE } from "../lib/admin.js";
import { buildHiddifyMasqueConfig } from "../lib/usque.js";
import { handleAdmin } from "../lib/bot.js";

// Fake Upstash pipeline incl. INCR + SET NX.
function fakeRedis() {
  const kv = new Map(), hashes = new Map(), sets = new Map(), zsets = new Map();
  const sent = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("api.telegram.org")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ ok: true }) };
    }
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "INCR") { const n = (Number(kv.get(a[0])) || 0) + 1;
        kv.set(a[0], String(n)); result = n; }
      else if (op === "DEL") result = kv.delete(a[0]) || sets.delete(a[0]) ? 1 : 0;
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], a[1]); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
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
      else if (op === "SREM") result = sets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      else if (op === "SCARD") result = sets.get(a[0])?.size || 0;
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv, sent };
}
const env = { ADMIN_IDS: "111", UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "t" };

test("name format: TYPE + 2-digit seq (grows past 99) + 2 letters", () => {
  assert.equal(formatIssuanceName("MYWG", 1, "AA"), "MYWG01AA");
  assert.equal(formatIssuanceName("CFWG", 9, "AB"), "CFWG09AB");
  assert.equal(formatIssuanceName("MYWG", 100, "ZZ"), "MYWG100ZZ");
  assert.ok(ISSUANCE_NAME_RE.test("MYWG100ZZ"));
  assert.ok(!ISSUANCE_NAME_RE.test("MYWG1AA"));
});

test("allocate: per-prefix seq, unique, collision retries letters", async () => {
  const { fetchImpl, kv } = fakeRedis();
  const a = await allocateIssuanceName(env, "mywg-conf", fetchImpl, () => "AA");
  const b = await allocateIssuanceName(env, "mywg-hiddify", fetchImpl, () => "AA");
  const c = await allocateIssuanceName(env, "cfwg", fetchImpl, () => "AB");
  assert.equal(a, "MYWG01AA");
  assert.equal(b, "MYWG02AA"); // MYWG counter shared conf+hiddify
  assert.equal(c, "CFWG01AB");
  // Collision: MYWG03AA pre-claimed, letters AA then BB -> BB wins
  kv.set("mysub:iss:name:MYWG03AA", "deadbeef");
  const letters = ["AA", "BB"];
  const d = await allocateIssuanceName(env, "mywg-conf", fetchImpl,
    () => letters.shift());
  assert.equal(d, "MYWG03BB");
  assert.equal(await allocateIssuanceName({}, "cfwg", fetchImpl), null);
});

test("record stores name + index; resolve by name/id; commands by name", async () => {
  const { fetchImpl, kv, sent } = fakeRedis();
  const name = await allocateIssuanceName(env, "mywg-conf", fetchImpl, () => "AA");
  const id = await recordIssuance(env,
    { type: "mywg-conf", userId: 42, endpoint: "e:2408", name }, fetchImpl, 1000);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).name, "MYWG01AA");
  assert.equal(kv.get("mysub:iss:name:MYWG01AA"), id);
  assert.equal(await resolveIssuanceId(env, "MYWG01AA", fetchImpl), id);
  assert.equal(await resolveIssuanceId(env, "mywg01aa", fetchImpl), id);
  assert.equal(await resolveIssuanceId(env, id, fetchImpl), id);
  assert.equal((await getIssuance(env, "MYWG01AA", fetchImpl)).id, id);

  const admin = { chatId: 1, userId: 111 };
  await handleAdmin(admin, env, fetchImpl, "/keys");
  assert.match(sent.at(-1).text, /Non-admin Keys/); // separated sections
  await handleAdmin(admin, env, fetchImpl, "adm:list:user:0");
  assert.match(sent.at(-1).text, /MYWG01AA/);
  await handleAdmin(admin, env, fetchImpl, "/keys MYWG01AA");
  assert.match(sent.at(-1).text, /MYWG01AA/);
  await handleAdmin(admin, env, fetchImpl, "/limit MYWG01AA 7");
  assert.ok(JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at > Date.now());
  await handleAdmin(admin, env, fetchImpl, "/unlimit MYWG01AA");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).expires_at, null);
  await handleAdmin(admin, env, fetchImpl, "/terminate MYWG01AA");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id}`)).status, "terminated");
});

test("old issuance without name backfilled on list", async () => {
  const { fetchImpl, kv } = fakeRedis();
  // Simulate pre-naming record directly in registry.
  kv.set("mysub:iss:abcd1234", JSON.stringify({ id: "abcd1234", type: "cfwg",
    ts: 500, user: "0123456789abcdef", endpoint: "e:2408",
    status: "active", expires_at: null }));
  await fetchImpl("https://redis.example/pipeline", { method: "POST",
    body: JSON.stringify([["ZADD", "mysub:iss:index", 500, "abcd1234"]]) });
  const rows = await listRecent(env, fetchImpl, 10);
  assert.match(rows[0].name, /^CFWG01[A-Z]{2}$/);
  assert.equal(kv.get(`mysub:iss:name:${rows[0].name}`), "abcd1234");
  assert.equal(JSON.parse(kv.get("mysub:iss:abcd1234")).name, rows[0].name);
});

test("Hiddify config carries unique name in title/tag/route", () => {
  const cfg = { private_key: "P", endpoint_pub_key: "K", ipv4: "172.16.0.2",
    ipv6: "2606:4700:110::1", endpoint_v4: "162.159.198.1",
    endpoint_v6: "2606:4700:103::", endpoint_h2_v4: "162.159.198.2",
    endpoint_h2_v6: "", id: "device-uuid" };
  const out = buildHiddifyMasqueConfig(cfg, "MYWG02AB");
  assert.match(out, /^#profile-title: base64:TVlXRzAyQUI=\n#content-disposition: attachment; filename="MYWG02AB\.json"\n/);
  const body = JSON.parse(out.split("\n").slice(2).join("\n"));
  assert.equal(body.outbounds[0].tag, "MYWG02AB");
  assert.equal(body.route.final, "MYWG02AB");
});
