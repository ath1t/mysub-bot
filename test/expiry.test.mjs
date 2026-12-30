import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { encryptSecret, decryptSecret, recordIssuance, terminateIssuance,
  sweepExpired, setExpiryDays, getExpiryConfig } from "../lib/admin.js";

function fake() {
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  const cfDeletes = [];
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.cloudflareclient.com")) {
      cfDeletes.push({ url: String(url), method: opts.method,
        auth: opts.headers.Authorization });
      return { ok: true, status: 200, json: async () => ({}) };
    }
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") { kv.set(a[0], a[1]); result = "OK"; }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZRANGEBYSCORE") result = [...(zsets.get(a[0]) || new Map())]
        .filter(([, s]) => s <= Number(a[2])).map(([m]) => m);
      else if (op === "ZCOUNT") result = [...(zsets.get(a[0])?.values() || [])]
        .filter((s) => s >= Number(a[1]) && s <= Number(a[2])).length;
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv, zsets, sets, cfDeletes };
}
const KEY = randomBytes(32).toString("base64");
const env = { ADMIN_IDS: "111", UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "x", REGISTRY_ENCRYPTION_KEY: KEY };
const acct = { id: "dev-1", token: "tok-secret", apiVersion: "v0a5641" };

test("encrypt/decrypt round-trip; unset key graceful", () => {
  const blob = encryptSecret(env, "hello-secret");
  assert.ok(!blob.includes("hello-secret"));
  assert.equal(decryptSecret(env, blob), "hello-secret");
  assert.equal(encryptSecret({}, "x"), null);
  assert.equal(decryptSecret({}, blob), null);
  assert.equal(encryptSecret({ REGISTRY_ENCRYPTION_KEY: "aGk=" }, "x"), null);
});

test("issuance stores ciphertext only + expiry; terminate deletes device", async () => {
  const { fetchImpl, kv, cfDeletes } = fake();
  const id = await recordIssuance(env,
    { type: "cfwg", userId: 555, endpoint: "e:2408", account: acct }, fetchImpl, 1_000_000);
  const stored = kv.get(`mysub:iss:${id}`);
  assert.ok(!stored.includes("tok-secret"), "token never plaintext in Redis");
  const item = JSON.parse(stored);
  assert.equal(item.expires_at, 1_000_000 + 30 * 86_400_000);
  const r = await terminateIssuance(env, id, fetchImpl);
  assert.equal(r.ok, true); assert.equal(r.deviceDeleted, true);
  assert.equal(cfDeletes.length, 1);
  assert.equal(cfDeletes[0].method, "DELETE");
  assert.match(cfDeletes[0].url, /v0a5641\/reg\/dev-1$/);
  assert.equal(cfDeletes[0].auth, "Bearer tok-secret");
  assert.ok(!kv.get(`mysub:iss:${id}`).includes("enc"), "ciphertext wiped");
});

test("sweep deletes expired only, expiry does not ban", async () => {
  const { fetchImpl, kv, sets, cfDeletes } = fake();
  await setExpiryDays(env, 1, fetchImpl);
  const old = await recordIssuance(env,
    { type: "cfwg", userId: 555, endpoint: "e", account: acct }, fetchImpl, 0);
  const fresh = await recordIssuance(env,
    { type: "cfwg", userId: 666, endpoint: "e",
      account: { ...acct, id: "dev-2" } }, fetchImpl, 2 * 86_400_000);
  const r = await sweepExpired(env, fetchImpl, 1.5 * 86_400_000);
  assert.deepEqual(r, { checked: 1, expired: 1, failed: 0, stale: 0, skipped: 0 });
  assert.equal(JSON.parse(kv.get(`mysub:iss:${old}`)).status, "expired");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${fresh}`)).status, "active");
  assert.equal(cfDeletes.length, 1);
  assert.equal(sets.get("mysub:banned")?.size || 0, 0);
});

test("unset key: no expiry, soft terminate, config not enforceable", async () => {
  const { fetchImpl, kv, cfDeletes } = fake();
  const noKey = { ...env, REGISTRY_ENCRYPTION_KEY: undefined };
  assert.equal((await getExpiryConfig(noKey, fetchImpl)).enforceable, false);
  const id = await recordIssuance(noKey,
    { type: "cfwg", userId: 555, endpoint: "e", account: acct }, fetchImpl, 0);
  const item = JSON.parse(kv.get(`mysub:iss:${id}`));
  assert.equal(item.expires_at, null); assert.ok(!item.enc);
  const r = await terminateIssuance(noKey, id, fetchImpl);
  assert.equal(r.ok, true); assert.equal(r.softOnly, true);
  assert.equal(cfDeletes.length, 0);
});
