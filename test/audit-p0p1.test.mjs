// Regression tests for the 2026-12-30 P0/P1 audit findings:
// P0 termall confirm · P1a decrypt abort · P1b record-before-send ·
// P1c cron fail-closed · P1d sweep recheck · P1e custom endpoint
// verbatim/strict · P1f HTML injection (manifest.top, issuanceLabel).
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import { recordIssuance, terminateIssuance, deleteIssuance, sweepExpired,
  issuanceLabel, validateServerField, getIssuance, getSubscription } from "../lib/admin.js";
import { handleAdmin, handleUpdate, handleUsque, statsMessage } from "../lib/bot.js";
import { buildHiddifyPaste, buildHiddifyMasqueConfig } from "../lib/usque.js";
import cronHandler, { cronAuthorized } from "../api/cron-expire.js";

const pin = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .publicKey.export({ type: "spki", format: "pem" });

function fake({ failRecords = 0 } = {}) {
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  const sent = [], cfDeletes = [], events = [];
  let recordFailsLeft = failRecords;
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("api.telegram.org")) {
      const body = JSON.parse(opts.body);
      sent.push(body);
      if (body.text?.includes("<pre>")) events.push("telegram-code");
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (u.includes("freeport-edge-board")) {
      const p = new URL(u).searchParams.get("p");
      const edge = p === "wireguard" ? { addr: "162.159.192.84", port: 1701 }
        : p === "masque-h3" ? { addr: "162.159.198.1", port: 4500 }
        : { addr: "162.159.198.114", port: 8095 };
      return { ok: true, json: async () => ({ edges: [edge] }) };
    }
    if (u.includes("api.cloudflareclient.com")) {
      if (opts.method === "DELETE") {
        cfDeletes.push(u); events.push("cf-delete");
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (u.includes("v0a5641")) return { ok: true, json: async () => ({
        id: "wg-dev", token: "wg-tok", config: {
          client_id: Buffer.from([1, 2, 3]).toString("base64"),
          interface: { addresses: { v4: "172.16.0.2/32" } },
          peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=" }] } }) };
      return opts.method === "POST"
        ? { ok: true, json: async () => ({ id: "masque-dev", token: "m-tok" }) }
        : { ok: true, json: async () => ({ id: "masque-dev", config: {
            interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
            peers: [{ public_key: pin,
              endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" } }] } }) };
    }
    const cmds = JSON.parse(opts.body);
    const isRecord = cmds.some(([op, k, f]) =>
      op === "HINCRBY" && k === "mysub:iss:stats" && f === "total" &&
      cmds.some(([o2, k2]) => o2 === "SET" && /^mysub:iss:[0-9a-f]{8}$/.test(k2)));
    if (isRecord) {
      events.push("record");
      if (recordFailsLeft > 0) {
        recordFailsLeft--;
        return { ok: false, status: 500, json: async () => ({}) };
      }
    }
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) || sets.delete(a[0]) ||
        hashes.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { const n = Number(kv.get(a[0]) || 0) + 1;
        kv.set(a[0], String(n)); result = n; }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "ZRANGEBYSCORE") {
        let rows = [...(zsets.get(a[0]) || new Map())]
          .filter(([, s]) => s <= Number(a[2])).sort((x, y) => x[1] - y[1]);
        if (a[3] === "LIMIT") rows = rows.slice(Number(a[4]), Number(a[4]) + Number(a[5]));
        result = rows.map(([m]) => m);
      }
      else if (op === "ZCOUNT") result = [...(zsets.get(a[0])?.values() || [])]
        .filter((s) => s >= Number(a[1]) && (a[2] === "+inf" || s <= Number(a[2]))).length;
      else if (op === "ZREVRANGE") result = [...(zsets.get(a[0]) || new Map())]
        .sort((x, y) => y[1] - x[1]).slice(Number(a[1]), Number(a[2]) + 1).map(([m]) => m);
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "HSET") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        hashes.get(a[0])[a[1]] = a[2]; result = 1; }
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
  return { fetchImpl, kv, zsets, sets, hashes, sent, cfDeletes, events };
}
const KEY = randomBytes(32).toString("base64");
const WRONG_KEY = randomBytes(32).toString("base64");
const env = { ADMIN_IDS: "111", BOT_TOKEN: "t",
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x",
  REGISTRY_ENCRYPTION_KEY: KEY };
const admin = { chatId: 1, userId: 111 };
const acct = { id: "dev-1", token: "tok", apiVersion: "v0a5641" };
const msg = (text) => ({ message: { chat: { id: 7, type: "private" },
  from: { id: 111 }, text } });
const codeBlocks = (sent) => sent.filter((m) => m.text?.includes("<pre>"));

// ---------- P0: adm:termall confirm ----------
test("P0 termall button confirms first; nothing terminated before ✅", async () => {
  const { fetchImpl, kv, sent, cfDeletes } = fake();
  const a = await recordIssuance(env, { type: "mywg-hiddify", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const b = await recordIssuance(env, { type: "mywg-hiddify", userId: 111, endpoint: "e",
    account: { ...acct, id: "dev-2" } }, fetchImpl);

  await handleAdmin(admin, env, fetchImpl, "adm:termall");
  assert.match(sent.at(-1).text, /Terminate ALL 2 active key\(s\)\?/);
  assert.match(sent.at(-1).text, /Irreversible/);
  const flat = sent.at(-1).reply_markup.inline_keyboard.flat();
  assert.ok(flat.some((x) => x.callback_data === "adm:termallok"));
  assert.ok(flat.some((x) => x.callback_data === "adm:settings")); // cancel
  assert.equal(JSON.parse(kv.get(`mysub:iss:${a}`)).status, "active");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${b}`)).status, "active");
  assert.equal(cfDeletes.length, 0);

  await handleAdmin(admin, env, fetchImpl, "/terminateall"); // no yes = prompt only
  assert.equal(JSON.parse(kv.get(`mysub:iss:${a}`)).status, "active");
  assert.equal(cfDeletes.length, 0);

  await handleAdmin(admin, env, fetchImpl, "adm:termallok");
  assert.match(sent.at(-1).text, /Terminated 2 issuance\(s\) \(2 device\(s\) deleted\)/);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${a}`)).status, "terminated");
  assert.equal(cfDeletes.length, 2);
});

// ---------- P1a: decrypt failure aborts, keeps record + ciphertext ----------
test("P1a decrypt failure: terminate/delete abort, record+enc kept, no orphan", async () => {
  const { fetchImpl, kv, sets, cfDeletes, sent } = fake();
  const bad = { ...env, REGISTRY_ENCRYPTION_KEY: WRONG_KEY };
  const noKey = { ...env, REGISTRY_ENCRYPTION_KEY: undefined };
  const id = await recordIssuance(env, { type: "mywg-hiddify", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const encBefore = JSON.parse(kv.get(`mysub:iss:${id}`)).enc;
  assert.ok(encBefore);

  for (const e of [bad, noKey]) {
    assert.deepEqual(await terminateIssuance(e, id, fetchImpl),
      { ok: false, reason: "decrypt-failed", item: JSON.parse(kv.get(`mysub:iss:${id}`)) });
    assert.equal((await deleteIssuance(e, id, fetchImpl)).reason, "decrypt-failed");
  }
  const kept = JSON.parse(kv.get(`mysub:iss:${id}`));
  assert.equal(kept.status, "active");
  assert.equal(kept.enc, encBefore); // ciphertext NOT wiped
  assert.equal(cfDeletes.length, 0);
  assert.equal(sets.get("mysub:banned")?.size || 0, 0); // no ban on abort

  // Admin sees a clear, actionable error.
  await handleAdmin(admin, bad, fetchImpl, `adm:termok:${id}`);
  assert.match(sent.at(-1).text, /decrypt-failed — record \+ ciphertext kept, device NOT deleted/);
  assert.match(sent.at(-1).text, /REGISTRY_ENCRYPTION_KEY/);

  // Correct key restored: terminate works again.
  const r = await terminateIssuance(env, id, fetchImpl);
  assert.equal(r.ok, true); assert.equal(r.deviceDeleted, true);
  assert.equal(cfDeletes.length, 1);
});

// ---------- P1d + P1a sweep ----------
test("P1d sweep rechecks record: extended/unlimited/missing/dead cleaned, not killed", async () => {
  const { fetchImpl, kv, zsets, cfDeletes } = fake();
  const now = 40 * 86_400_000; // past the 30d default expiry
  const mk = (dev, ts) => recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: { ...acct, id: dev } },
    fetchImpl, ts);
  const extended = await mk("dev-ext", 0);          // queue due, record extended
  const unlimited = await mk("dev-unlim", 0);       // queue due, record unlimited
  const dead = await mk("dev-dead", 0);             // already terminated, stale queue
  const due = await mk("dev-due", 0);               // genuinely expired
  const ext = JSON.parse(kv.get(`mysub:iss:${extended}`));
  ext.expires_at = now + 30 * 86_400_000;
  kv.set(`mysub:iss:${extended}`, JSON.stringify(ext)); // queue score stays old
  const unl = JSON.parse(kv.get(`mysub:iss:${unlimited}`));
  unl.expires_at = null;
  kv.set(`mysub:iss:${unlimited}`, JSON.stringify(unl));
  await terminateIssuance(env, dead, fetchImpl);
  const q = zsets.get("mysub:iss:expiry");
  q.set(dead, 0); q.set("deadbeef", 0);             // stale + missing entries
  // Genuinely-due entry sits behind stale ones: must not starve.
  const r = await sweepExpired(env, fetchImpl, now);
  assert.equal(r.expired, 1);
  assert.equal(r.stale, 4); // extended, unlimited, dead, missing
  assert.equal(r.failed, 0); assert.equal(r.skipped, 0);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${extended}`)).status, "active");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${unlimited}`)).status, "active");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${due}`)).status, "expired");
  assert.equal(q.get(extended), now + 30 * 86_400_000); // re-queued, expiry preserved
  assert.equal(q.has(unlimited), false);
  assert.equal(q.has(dead), false);
  assert.equal(q.has("deadbeef"), false);
  assert.equal(q.has(due), false);
  assert.equal(cfDeletes.length, 2); // dead (manual) + due only
});

test("P1a sweep skips undecryptable, keeps it queued, later entries still expire", async () => {
  const { fetchImpl, kv, zsets, cfDeletes } = fake();
  const now = 40 * 86_400_000;
  const stuck = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: acct }, fetchImpl, 0);
  const due = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: { ...acct, id: "dev-2" } },
    fetchImpl, 0);
  const encBefore = JSON.parse(kv.get(`mysub:iss:${stuck}`)).enc;
  // Wrong key for both would skip both; instead corrupt only `stuck`'s
  // ciphertext so `due` (behind it in the queue) must still expire.
  const item = JSON.parse(kv.get(`mysub:iss:${stuck}`));
  item.enc = item.enc.slice(0, -4) + "AAAA";
  kv.set(`mysub:iss:${stuck}`, JSON.stringify(item));
  const r = await sweepExpired(env, fetchImpl, now);
  assert.deepEqual(r, { checked: 2, expired: 1, failed: 0, stale: 0, skipped: 1 });
  const kept = JSON.parse(kv.get(`mysub:iss:${stuck}`));
  assert.equal(kept.status, "active");
  assert.equal(kept.enc, item.enc); // not wiped
  assert.ok(encBefore !== kept.enc); // (corrupted fixture sanity)
  assert.ok(zsets.get("mysub:iss:expiry").has(stuck)); // retry after key fix
  assert.equal(JSON.parse(kv.get(`mysub:iss:${due}`)).status, "expired");
  assert.equal(cfDeletes.length, 1);
});

// ---------- P1b: record before send ----------
test("P1b record-before-send: recorded first, expiry from record, silent state link", async () => {
  const { fetchImpl, sent, events, kv } = fake();
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 111 }, env, fetchImpl,
    "combined", { silentChat: true, state }), true);
  assert.equal(codeBlocks(sent).length, 0, "silentChat: no chat link");
  assert.match(state.subName, /^SUB\d{2,}[A-Z]{2}$/);
  assert.match(state.subUrl, /mysub-bot\.vercel\.app\/s\/[A-Za-z0-9_-]{40,}/);
  assert.ok(!state.subUrl.includes("wg://"), "no key blocks in link");
  assert.ok(events.includes("record") && !events.includes("telegram-code"),
    `recorded, nothing sent to chat: ${events}`);
  const item = await getIssuance(env, state.subName, fetchImpl);
  assert.ok(item?.enc && item.expires_at > Date.now());
  const days = (item.expires_at - Date.now()) / 86_400_000;
  assert.ok(days > 29 && days <= 30, `expiry ~30d from record: ${days}`);
  assert.ok(kv.has(`mysub:iss:${item.id}`));
  assert.equal(await handleUpdate(msg("/mywg"), env, fetchImpl), true);
  assert.match(sent.filter((m) => m.text).at(-1).text, /All controls are in the app/);
  assert.equal(codeBlocks(sent).length, 0);
});

test("P1b MYWG record failure: withheld+deleted, none delivered", async () => {
  const { fetchImpl, sent, cfDeletes } = fake({ failRecords: 4 });
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 111 }, env, fetchImpl,
    "combined", { silentChat: true, state }), false);
  assert.equal(codeBlocks(sent).length, 0, "unrecorded key withheld");
  assert.equal(sent.length, 0, "silentChat: failure only in state");
  assert.equal(cfDeletes.length, 4, "all devices deleted");
  assert.equal(state.failed, true);
  assert.match(state.reason, /Subscription NOT delivered:.*registry recording failed/);
  assert.equal(state.subUrl, undefined);
});

test("P1b FPWG (phone edges) record failure: withheld+deleted, none delivered", async () => {
  const { fetchImpl, sent, cfDeletes } = fake({ failRecords: 4 });
  const state = {};
  const phoneEdges = {
    masque: { h3: { addr: "162.159.198.1", port: 4500 },
              h2: { addr: "162.159.198.114", port: 8095 } },
    wg: { addr: "162.159.192.84", port: 1701 } };
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 111 }, env, fetchImpl,
    "combined", { silentChat: true, state, phoneEdges }), false);
  assert.equal(codeBlocks(sent).length, 0, "unrecorded key withheld");
  assert.equal(cfDeletes.length, 4, "all devices deleted");
  assert.match(state.reason, /Subscription NOT delivered/);
  assert.equal(state.subUrl, undefined);
});

test("P1b legacy no-registry: delivered via state, no expiry claimed", async () => {
  const { fetchImpl, sent } = fake();
  const legacy = { ADMIN_IDS: "111", BOT_TOKEN: "t" };
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 111 }, legacy, fetchImpl,
    "combined", { silentChat: true, state }), true);
  assert.equal(state.subName, "MYWG+FPWG");
  assert.match(state.subUrl, /\/s\/[A-Za-z0-9_-]{40,}/);
  assert.equal(codeBlocks(sent).length, 0, "silentChat: no chat link");
  const sub = await getSubscription(legacy, state.subUrl.split("/s/")[1], fetchImpl);
  assert.equal(sub.ok, true);
  assert.equal(sub.expires_at, null, "no expiry claimed without registry");
  assert.equal(sub.blocks.length, 2);
});

// ---------- P1c: cron fail-closed ----------
test("P1c cron fails closed without CRON_SECRET, timing-safe Bearer check", async () => {
  assert.equal(cronAuthorized("Bearer s3cret", "s3cret"), true);
  assert.equal(cronAuthorized("Bearer wrong", "s3cret"), false);
  assert.equal(cronAuthorized("s3cret", "s3cret"), false);
  assert.equal(cronAuthorized(undefined, "s3cret"), false);
  assert.equal(cronAuthorized("Bearer s3cret", ""), false);
  assert.equal(cronAuthorized("Bearer s3cret", undefined), false);

  const call = async (headers) => {
    let status, body;
    const res = { status(c) { status = c; return this; },
      json(b) { body = b; return this; } };
    await cronHandler({ method: "GET", headers }, res);
    return { status, body };
  };
  const saved = { ...process.env };
  try {
    delete process.env.CRON_SECRET;
    delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
    assert.equal((await call({})).status, 503); // fail closed, not open
    assert.equal((await call({ authorization: "Bearer anything" })).status, 503);
    process.env.CRON_SECRET = "s3cret";
    assert.equal((await call({})).status, 401); // unsigned
    assert.equal((await call({ authorization: "Bearer wrong" })).status, 401);
    const ok = await call({ authorization: "Bearer s3cret" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
  } finally {
    for (const k of ["CRON_SECRET", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN",
      "KV_REST_API_URL", "KV_REST_API_TOKEN"]) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});

// ---------- P1e: custom endpoint verbatim + strict ----------
const cfg = { private_key: "k", endpoint_public_key: "p", ipv4: "172.16.0.2",
  ipv6: "2606:4700:110::2", endpoint_v4: "162.159.198.1",
  endpoint_v6: "2606:4700:103::", endpoint_h2_v4: "162.159.198.2",
  endpoint_h2_v6: "", id: "dev" };
const pasteParams = (server) =>
  new URL(buildHiddifyPaste(cfg, "MYWG01AA", server).trim().split("\n")[1]).searchParams;

test("P1e custom endpoint applied as entered: hostname, IPv4 port, [IPv6]", () => {
  for (const ep of ["example.com:8443", "162.159.199.7:8443", "[2606:4700:103::5]:8443"]) {
    const q = pasteParams({ endpointMode: "custom", customEndpoint: ep, portOverride: 443 });
    assert.equal(q.get("endpoint"), ep, ep);   // entered port wins over override
    assert.equal(q.get("cfdef"), ep, ep);
  }
  const file = buildHiddifyMasqueConfig(cfg, "MYWG01AA",
    { endpointMode: "custom", customEndpoint: "example.com:8443" });
  assert.match(file, /"endpoint_v4": "example\.com:8443"/);
  assert.match(file, /"endpoint_h2_v4": "example\.com:8443"/);
  // Fixed mode: port override still applies to default endpoints.
  const q = pasteParams({ endpointMode: "fixed", customEndpoint: "example.com:8443", portOverride: 8443 });
  assert.equal(q.get("endpoint"), "162.159.198.1:8443");
  assert.equal(q.get("cfdef"), "162.159.198.2:8443");
});

test("P1e invalid custom endpoint / port throws, never silently mangled", () => {
  for (const ep of ["bad host:443", "example.com:0", "example.com:99999",
    "example.com", "999.1.1.1:443", "example.com:0443", "example.com:443.0",
    "https://example.com:443", "user@example.com:443", "example.com:443/path",
    "[2606:4700:103::5]443", "2606:4700:103::5:443", "-bad.com:443", "a..b:443"]) {
    assert.throws(() => pasteParams({ endpointMode: "custom", customEndpoint: ep }),
      /invalid custom endpoint/, ep);
    assert.equal(validateServerField("customEndpoint", ep).ok, false, ep);
  }
  assert.equal(validateServerField("customEndpoint", "example.com:8443").ok, true);
  assert.equal(validateServerField("customEndpoint", "[2606:4700:103::5]:8443").ok, true);
  assert.equal(validateServerField("portOverride", "443.0").ok, false);
  assert.equal(validateServerField("portOverride", "+443").ok, false);
  assert.equal(validateServerField("portOverride", "8443").value, 8443);
  assert.throws(() => pasteParams({ endpointMode: "fixed", portOverride: 99999 }),
    /invalid port override/);
});

test("P1e invalid stored custom endpoint: MYWG MASQUE refused+deleted, FPWG+Shadowrocket delivered", async () => {
  const { fetchImpl, sent, cfDeletes, hashes } = fake();
  hashes.set("mysub:server", { endpointMode: "custom", customEndpoint: "bad host:99999" });
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 111 }, env, fetchImpl,
    "combined", { silentChat: true, state }), true);
  assert.match(state.subUrl, /\/s\/[A-Za-z0-9_-]{40,}/);
  assert.equal(codeBlocks(sent).length, 0, "silentChat: no chat link");
  assert.equal(cfDeletes.length, 1);
  assert.match(cfDeletes[0], /masque-dev/);
  const sub = await getSubscription(env, state.subUrl.split("/s/")[1], fetchImpl);
  assert.equal(sub.ok, true);
  const masque = sub.blocks.find((b) => b.kind === "masque").content;
  const wg = sub.blocks.find((b) => b.kind === "wg").content;
  assert.equal(masque.match(/masque:\/\//g).length, 1,
    "only FPWG MASQUE (Freeport edges) survives invalid custom endpoint");
  assert.equal(wg.match(/wg:\/\//g).length, 2, "both Shadowrocket lines delivered");
});

// ---------- P1f: HTML injection ----------
test("P1f manifest.top/count type-checked, no HTML injection", async () => {
  const evil = async () => ({ ok: true, json: async () =>
    ({ count: 1845, top: '<a href="https://evil.example">x</a>' }) });
  const m = await statsMessage(evil);
  assert.ok(!m.text.includes("evil.example"));
  assert.ok(!m.text.includes("<a "));
  assert.match(m.text, /Top-latency\s+<b>—<\/b>/);
  assert.match(m.text, /1,845/);
  const badCount = async () => ({ ok: true, json: async () =>
    ({ count: "<b>1</b>", top: 100 }) });
  assert.match((await statsMessage(badCount)).text, /Unavailable/);
  const nan = async () => ({ ok: true, json: async () => ({ count: NaN, top: Infinity }) });
  assert.match((await statsMessage(nan)).text, /Unavailable/);
});

test("P1f issuanceLabel sanitised; tampered record cannot inject HTML", async () => {
  assert.equal(issuanceLabel({ name: "MYWG01AA", id: "abcd1234" }), "MYWG01AA");
  assert.equal(issuanceLabel({ name: '<a href="x">evil</a>', id: "abcd1234" }), "abcd1234");
  assert.equal(issuanceLabel({ name: "<b>x</b>", id: "<script>" }), "?");
  assert.equal(issuanceLabel(null), "?");

  const { fetchImpl, kv, sent } = fake();
  const id = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const item = JSON.parse(kv.get(`mysub:iss:${id}`));
  item.name = '<a href="https://evil.example">click</a>';
  item.type = "<b>pwn</b>";
  kv.set(`mysub:iss:${id}`, JSON.stringify(item));
  await handleAdmin(admin, env, fetchImpl, `adm:view:${id}`);
  assert.ok(!sent.at(-1).text.includes("evil.example"));
  assert.ok(!sent.at(-1).text.includes("<a "));
  assert.ok(sent.at(-1).text.includes("&lt;b&gt;pwn&lt;/b&gt;"));
  assert.ok(sent.at(-1).text.includes(id)); // falls back to safe ID label
  await handleAdmin(admin, env, fetchImpl, "adm:list");
  assert.ok(!sent.at(-1).text.includes("evil.example"));
});

test("P0/P1a termall reports decrypt failures and keeps those keys", async () => {
  const { fetchImpl, kv, sent, cfDeletes } = fake();
  const good = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: acct }, fetchImpl);
  const stuck = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: { ...acct, id: "dev-2" } },
    fetchImpl);
  const item = JSON.parse(kv.get(`mysub:iss:${stuck}`));
  item.enc = item.enc.slice(0, -4) + "AAAA";
  kv.set(`mysub:iss:${stuck}`, JSON.stringify(item));
  await handleAdmin(admin, env, fetchImpl, "adm:termallok");
  assert.match(sent.at(-1).text, /Terminated 1 issuance\(s\)/);
  assert.match(sent.at(-1).text, /1 failed and were kept/);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${good}`)).status, "terminated");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${stuck}`)).status, "active");
  assert.equal(cfDeletes.length, 1);
});

test("P1d sweep limit bounds terminations, stale entries don't consume it", async () => {
  const { fetchImpl, kv, zsets } = fake();
  const now = 40 * 86_400_000;
  for (let i = 0; i < 5; i++) zsets.set("mysub:iss:expiry",
    (zsets.get("mysub:iss:expiry") || new Map()).set(`missing${i}`, 0));
  const a = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: acct }, fetchImpl, 0);
  const b = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 111, endpoint: "e", account: { ...acct, id: "dev-2" } },
    fetchImpl, 0);
  const r = await sweepExpired(env, fetchImpl, now, 1);
  assert.equal(r.stale, 5);
  assert.equal(r.expired, 1); // limit=1 real termination, stale didn't eat it
  const statuses = [a, b].map((id) => JSON.parse(kv.get(`mysub:iss:${id}`)).status);
  assert.deepEqual(statuses.sort(), ["active", "expired"]);
  const r2 = await sweepExpired(env, fetchImpl, now, 1);
  assert.equal(r2.expired, 1); // remainder next sweep
});

test("P1e Freeport edges win verbatim; invalid custom only blocks when needed", () => {
  const fp = { h3: { addr: "162.159.198.1", port: 4500 },
    h2: { addr: "162.159.198.114", port: 8095 } };
  const q = pasteParams({ endpointMode: "custom", customEndpoint: "bad host:1",
    freeport: fp });
  assert.equal(q.get("endpoint"), "162.159.198.1:4500");
  assert.equal(q.get("cfdef"), "162.159.198.114:8095");
  assert.throws(() => pasteParams({ endpointMode: "custom",
    customEndpoint: "bad host:1", freeport: { h3: fp.h3, h2: null } }),
    /invalid custom endpoint/);
});
