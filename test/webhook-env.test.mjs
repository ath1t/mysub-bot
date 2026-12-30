import { test } from "node:test";
import assert from "node:assert/strict";
import { envFromProcess } from "../api/webhook.js";
import { isAdmin } from "../lib/admin.js";

// Regression: webhook used to forward only BOT_TOKEN/WEBHOOK_SECRET, so
// /admin never worked and Upstash registry/ratelimit stayed inactive
// even with the vars set in Vercel.
test("webhook env forwards admin + redis vars", () => {
  const env = envFromProcess({
    BOT_TOKEN: "b", WEBHOOK_SECRET: "s", ADMIN_IDS: "111,222",
    UPSTASH_REDIS_REST_URL: "https://redis.example",
    UPSTASH_REDIS_REST_TOKEN: "t",
    KV_REST_API_URL: "https://kv.example", KV_REST_API_TOKEN: "k",
    UNRELATED: "nope",
  });
  assert.equal(env.ADMIN_IDS, "111,222");
  assert.equal(env.UPSTASH_REDIS_REST_URL, "https://redis.example");
  assert.equal(env.UPSTASH_REDIS_REST_TOKEN, "t");
  assert.equal(env.KV_REST_API_URL, "https://kv.example");
  assert.equal(env.KV_REST_API_TOKEN, "k");
  assert.equal(env.UNRELATED, undefined);
  // Admin gate sees the forwarded IDs.
  assert.equal(isAdmin(111, env), true);
  assert.equal(isAdmin(999, env), false);
});
