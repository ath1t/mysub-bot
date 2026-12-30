import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { validateProbePayload, storePhoneProbe, phoneBestEndpoint,
  validateInitData, handleProbePost, PHONE_PROBE_STALE_MS }
  from "../lib/phoneprobe.js";
import { validateServerField, setServerSetting, getServerSettings }
  from "../lib/admin.js";
import { serverEditorMessage, handleUpdate } from "../lib/bot.js";

function fakeRedis() {
  const kv = new Map(), hashes = new Map();
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("api.telegram.org"))
      return { ok: true, json: async () => ({ ok: true, result: {} }) };
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") { kv.set(a[0], a[1]); result = "OK"; }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "HSET") { (hashes.get(a[0]) || hashes.set(a[0], {}).get(a[0]))[a[1]] = a[2]; result = 1; }
      else if (op === "HGETALL") result = Object.entries(hashes.get(a[0]) || {}).flatMap(([k, v]) => [k, String(v)]);
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv };
}
const env = { ADMIN_IDS: "111", BOT_TOKEN: "123:abc",
  UPSTASH_REDIS_REST_URL: "https://r.example", UPSTASH_REDIS_REST_TOKEN: "x" };
const payload = { type: "phone-probe", results: [
  { host: "162.159.198.1", latencyMs: 5, status: "reachable" },   // MASQUE, excluded from best
  { host: "8.8.8.8", latencyMs: 1, status: "reachable" },          // poisoned, dropped
  { host: "162.159.193.10", latencyMs: 42, status: "reachable" },
  { host: "engage.cloudflareclient.com", latencyMs: 90, status: "reachable" },
  { host: "188.114.97.2", latencyMs: null, status: "timeout" },
  { host: "162.159.193.10", latencyMs: 1, status: "reachable" },   // dup dropped
]};

test("payload validation: WARP ranges only, MASQUE excluded, ranked", () => {
  const v = validateProbePayload(payload, 1000);
  assert.equal(v.ok, true);
  assert.equal(v.record.best, "162.159.193.10:2408");
  assert.ok(!v.record.results.some((r) => r.host === "8.8.8.8"));
  assert.equal(v.record.results.filter((r) => r.host === "162.159.193.10").length, 1);
  assert.equal(validateProbePayload({ type: "x", results: [] }).ok, false);
  assert.equal(validateProbePayload({ type: "phone-probe",
    results: [{ host: "evil.example", latencyMs: 1 }] }).ok, false);
});

test("store + phonebest endpoint fresh/stale fallback + mode applies", async () => {
  const { fetchImpl } = fakeRedis();
  const v = validateProbePayload(payload, 1_000_000);
  assert.equal(await storePhoneProbe(env, v.record, fetchImpl), true);
  assert.equal(await phoneBestEndpoint(env, fetchImpl, 1_001_000), "162.159.193.10:2408");
  assert.equal(await phoneBestEndpoint(env, fetchImpl,
    1_000_000 + PHONE_PROBE_STALE_MS + 1), "engage.cloudflareclient.com:2408");
  assert.equal(validateServerField("endpointMode", "phonebest").value, "phonebest");
  await setServerSetting(env, "endpointMode", "phonebest", fetchImpl);
  assert.equal((await getServerSettings(env, fetchImpl)).endpointMode, "phonebest");
  const view = serverEditorMessage({ endpointMode: "phonebest",
    customEndpoint: "engage.cloudflareclient.com:2408", portOverride: null,
    dns: "1.1.1.1", mtu: 1280, keepalive: 25, allowedIps: "v4v6",
    scanner: true, vhttp: "auto" }, null, v.record);
  const flat = view.reply_markup.inline_keyboard.flat();
  assert.ok(flat.some((b) => b.text.includes("📱 Phone best ✓")));
  assert.ok(flat.some((b) => b.text.includes("📱 Phone probe") &&
    b.web_app?.url.endsWith("/probe.html")));
  assert.match(view.text, /Phone best/);
});

function makeInitData(userId, token = env.BOT_TOKEN) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: "AAE", user: JSON.stringify({ id: userId, first_name: "T" }) });
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}

test("initData HMAC + admin gate on probe POST", async () => {
  assert.equal(validateInitData(makeInitData(111), env.BOT_TOKEN)?.id, 111);
  assert.equal(validateInitData(makeInitData(111) + "x", env.BOT_TOKEN), null);
  assert.equal(validateInitData(makeInitData(111, "wrong"), env.BOT_TOKEN), null);
  const { fetchImpl } = fakeRedis();
  const ok = await handleProbePost(env,
    { initData: makeInitData(111), payload }, fetchImpl);
  assert.equal(ok.status, 200); assert.equal(ok.body.best, "162.159.193.10:2408");
  const nonAdmin = await handleProbePost(env,
    { initData: makeInitData(999), payload }, fetchImpl);
  assert.equal(nonAdmin.status, 403);
  const bad = await handleProbePost(env, { initData: "junk", payload }, fetchImpl);
  assert.equal(bad.status, 401);
});

test("web_app_data + /phoneprobe paste intake, non-admin silent", async () => {
  const sent = [];
  const { fetchImpl: redisFetch } = fakeRedis();
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("api.telegram.org")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ ok: true, result: {} }) };
    }
    return redisFetch(url, opts);
  };
  const upd = (from, extra) => ({ message: { chat: { id: 5, type: "private" },
    from: { id: from }, ...extra } });
  assert.equal(await handleUpdate(upd(111,
    { web_app_data: { data: JSON.stringify(payload) } }), env, fetchImpl), true);
  assert.match(sent.at(-1).text, /Phone probe saved/);
  assert.equal(await handleUpdate(upd(111,
    { text: "/phoneprobe " + JSON.stringify(payload) }), env, fetchImpl), true);
  const before = sent.length;
  assert.equal(await handleUpdate(upd(999,
    { web_app_data: { data: JSON.stringify(payload) } }), env, fetchImpl), false);
  assert.equal(sent.length, before); // silent
});
