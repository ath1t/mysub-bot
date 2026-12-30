import { test } from "node:test";
import assert from "node:assert/strict";
import { alertAdmins, alertSweepFailure, sweepFailure } from "../lib/admin.js";

// Fake Redis pipeline + Telegram capture.
function fakeFetch({ redisDown = false } = {}) {
  const kv = new Map(); const sent = [];
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.telegram.org")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (redisDown) return { ok: false, json: async () => ({}) };
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, k, v, ...rest]) => {
      if (op === "SET" && rest.includes("NX")) {
        if (kv.has(k)) return { result: null };
        kv.set(k, v); return { result: "OK" };
      }
      return { result: null };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, sent, kv };
}
const env = { BOT_TOKEN: "t", ADMIN_IDS: "111, 222",
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };

test("sweepFailure: only unavailable/failed/skipped alert", () => {
  assert.equal(sweepFailure({ checked: 3, expired: 2, failed: 0, skipped: 0 }), null);
  assert.match(sweepFailure({ unavailable: true }), /unavailable/);
  assert.match(sweepFailure({ failed: 2 }), /2 termination/);
  assert.match(sweepFailure({ skipped: 1 }), /undecryptable/);
});

test("alert goes to admins only, deduped 24h per reason", async () => {
  const { fetchImpl, sent } = fakeFetch();
  const r1 = await alertSweepFailure(env, { unavailable: true }, "daily cron", fetchImpl, 1000);
  assert.equal(r1.sent, 2);
  assert.deepEqual(sent.map((m) => m.chat_id), ["111", "222"]);
  assert.match(sent[0].text, /expiry sweep failure/);
  const r2 = await alertSweepFailure(env, { unavailable: true }, "daily cron", fetchImpl, 2000);
  assert.equal(r2.deduped, true); assert.equal(sent.length, 2); // no spam
  const r3 = await alertSweepFailure(env, { failed: 1 }, "daily cron", fetchImpl, 3000);
  assert.equal(r3.sent, 2); // different reason still alerts
  const ok = await alertSweepFailure(env, { failed: 0, skipped: 0 }, "daily cron", fetchImpl, 4000);
  assert.equal(ok.sent, 0);
});

test("redis down: memory throttle still alerts once, no admin/token = silent", async () => {
  const { fetchImpl, sent } = fakeFetch({ redisDown: true });
  const a = await alertAdmins(env, "registry unavailable", "daily cron", fetchImpl, 10_000_000);
  assert.equal(a.sent, 2);
  const b = await alertAdmins(env, "registry unavailable", "daily cron", fetchImpl, 10_001_000);
  assert.equal(b.deduped, true); assert.equal(sent.length, 2);
  assert.equal((await alertAdmins({ BOT_TOKEN: "t" }, "x", "", fetchImpl)).sent, 0);
  assert.equal((await alertAdmins({ ADMIN_IDS: "111" }, "x", "", fetchImpl)).sent, 0);
});
