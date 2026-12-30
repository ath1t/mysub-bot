import test from "node:test";
import assert from "node:assert/strict";
import { checkDurableLimit, durableConfigured } from "../lib/ratelimit.js";

const env = { UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "t" };
const fake = (g, u) => async (url, opts) => {
  assert.match(url, /\/pipeline$/);
  const cmds = JSON.parse(opts.body);
  assert.equal(cmds[0][0], "INCRBY");
  return { ok: true, json: async () => [{ result: g }, { result: 1 }, { result: u }, { result: 1 }] };
};

test("durable: unconfigured falls back ok", async () => {
  assert.equal(durableConfigured({}), false);
  assert.deepEqual(await checkDurableLimit(1, 1, {}), { ok: true, durable: false });
});
test("durable: under caps ok, cost counted", async () => {
  const r = await checkDurableLimit(1, 2, env, fake(2, 2));
  assert.equal(r.ok, true); assert.equal(r.global, 2);
});
test("durable: global cap blocks", async () => {
  assert.equal((await checkDurableLimit(1, 1, env, fake(31, 1))).reason, "global");
});
test("durable: per-user daily cap blocks", async () => {
  assert.equal((await checkDurableLimit(1, 1, env, fake(5, 11))).reason, "user");
});
test("durable: redis down fails closed", async () => {
  const down = async () => { throw new Error("down"); };
  assert.equal((await checkDurableLimit(1, 1, env, down)).reason, "unavailable");
});
