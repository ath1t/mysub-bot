import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { pickPhoneEdges, verifyInitData, acceptProbe, getPhoneEdges,
  PROBE_CANDIDATES, rankPhoneEdges } from "../lib/probe.js";
import { handleUpdate, fpwgOfferMessage, mainMenu } from "../lib/bot.js";

function initData(token, userId, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: "AAE",
    user: JSON.stringify({ id: userId, first_name: "T" }),
  });
  const check = [...params.entries()].sort(([a], [b]) => a < b ? -1 : 1)
    .map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}
const results = [
  { kind: "masque", addr: "162.159.198.1", port: 443, ms: 900 },
  { kind: "masque", addr: "162.159.198.2", port: 8443, ms: 120 },
  { kind: "wg", addr: "162.159.192.1", port: 2408, ms: 800 },
  { kind: "wg", addr: "188.114.97.1", port: 4500, ms: 200 },
  { kind: "wg", addr: "8.8.8.8", port: 2408, ms: 1 },        // poisoned: dropped
  { kind: "masque", addr: "162.159.198.1", port: 443, ms: -5 }, // invalid ms
];

test("probe candidates all in WARP ranges", () => {
  assert.equal(PROBE_CANDIDATES.length, 56);
  assert.ok(pickPhoneEdges(PROBE_CANDIDATES.map((c) => ({ ...c, ms: 100 }))));
});

test("pickPhoneEdges: fastest valid, poisoned dropped", () => {
  assert.deepEqual(pickPhoneEdges(results), {
    masque: { h3: { addr: "162.159.198.2", port: 8443 },
              h2: { addr: "162.159.198.1", port: 443 } },
    wg: { addr: "188.114.97.1", port: 4500 },
  });
  assert.equal(pickPhoneEdges([]), null);
  assert.equal(pickPhoneEdges([{ kind: "wg", addr: "8.8.8.8", port: 1, ms: 1 }]), null);
  assert.equal(pickPhoneEdges("nope"), null);
});

test("initData HMAC + freshness", () => {
  assert.equal(verifyInitData(initData("tok", 42), "tok")?.id, 42);
  assert.equal(verifyInitData(initData("tok", 42), "wrong"), null);
  assert.equal(verifyInitData(initData("tok", 42, 1), "tok"), null); // stale
  assert.equal(verifyInitData("garbage", "tok"), null);
});

test("acceptProbe: any authenticated user, stores edges", async () => {
  const store = new Map();
  const fakeRedis = async (url, opts) => {
    const cmds = JSON.parse(opts.body);
    return { ok: true, json: async () => cmds.map(([op, k, v]) => {
      if (op === "SET") { store.set(k, v); return { result: "OK" }; }
      return { result: store.get(k) ?? null };
    }) };
  };
  const env = { BOT_TOKEN: "tok", ADMIN_IDS: "42",
    UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };
  const ok = await acceptProbe(env, { initData: initData("tok", 42), results }, fakeRedis);
  assert.equal(ok.ok, true);
  assert.equal(ok.edges.wg.addr, "188.114.97.1");
  assert.deepEqual(await getPhoneEdges(env, 42, fakeRedis), ok.edges);
  // stale stored edges -> null (Freeport fallback)
  assert.equal(await getPhoneEdges(env, 42, fakeRedis, Date.now() + 11 * 60_000), null);
  const nonAdmin = await acceptProbe(env, { initData: initData("tok", 7), results }, fakeRedis);
  assert.equal(nonAdmin.ok, true); // monthly limit applies at generation
  const bad = await acceptProbe(env, { initData: "x", results }, fakeRedis);
  assert.deepEqual([bad.ok, bad.status], [false, 401]);
});

test("internal offer keeps probe; chat /fpwg is Open App only", async () => {
  const offer = fpwgOfferMessage();
  const flat = offer.reply_markup.inline_keyboard.flat();
  assert.ok(flat.some((b) => b.web_app?.url.endsWith("/probe.html")));
  assert.ok(flat.some((b) => b.callback_data === "fpwg-now"));
  assert.ok(mainMenu().inline_keyboard.flat()
    .some((b) => b.web_app?.url.endsWith("/app.html")));
  const calls = [];
  const fake = async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const env = { BOT_TOKEN: "t", WEBHOOK_SECRET: "s", ADMIN_IDS: "42" };
  const msg = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/fpwg" } };
  assert.equal(await handleUpdate(msg, env, fake), true);
  assert.match(calls.at(-1).text, /All controls are in the app/);
  assert.deepEqual(calls.at(-1).reply_markup.inline_keyboard.flat()
    .map((b) => b.text), [">_ Open MySub App"]);
});

test("median ranking: lucky sample loses, kinds ranked separately", () => {
  const r = [
    { kind:"masque", addr:"162.159.198.1", port:443, ms:50 },
    { kind:"masque", addr:"162.159.198.1", port:443, ms:900 },
    { kind:"masque", addr:"162.159.198.1", port:443, ms:950 },
    { kind:"masque", addr:"162.159.198.2", port:443, ms:200 },
    { kind:"masque", addr:"162.159.198.2", port:443, ms:210 },
    { kind:"masque", addr:"162.159.198.2", port:443, ms:190 },
    { kind:"wg", addr:"162.159.192.1", port:2408, ms:10 },
  ];
  const rank = rankPhoneEdges(r);
  assert.equal(rank.masque[0].addr, "162.159.198.2"); // median 200 < 900
  assert.equal(rank.masque[0].ms, 200);
  assert.equal(rank.masque[0].samples, 3);
  assert.equal(rank.wg[0].ms, 10); // WG never mixes into MASQUE rank
  const pick = pickPhoneEdges(r);
  assert.equal(pick.masque.h3.addr, "162.159.198.2");
  assert.equal(pick.masque.h2.addr, "162.159.198.1"); // distinct fallback
  assert.equal(pick.wg.addr, "162.159.192.1");
  assert.deepEqual(rankPhoneEdges("nope"), { masque: [], wg: [] });
  assert.ok(pickPhoneEdges(Array(300).fill(r[0]))); // oversize truncated, not dead-end
});

import { learnProfile, planFromProfile, probePlan } from "../lib/probe.js";
test("reachability: answered > refused > timeout-dead excluded; burst rps tiebreak", () => {
  const r = [
    { kind:"masque", addr:"162.159.198.1", port:443, ms:10, outcome:"timeout" },
    { kind:"masque", addr:"162.159.198.2", port:443, ms:5, outcome:"refused" },
    { kind:"masque", addr:"162.159.199.1", port:443, ms:300, outcome:"answered" },
    { kind:"masque", addr:"162.159.199.2", port:443, ms:320, outcome:"answered", rps:10 },
  ];
  const rank = rankPhoneEdges(r);
  assert.equal(rank.masque.length, 3); // timeout-only dead excluded
  assert.equal(rank.masque[0].addr, "162.159.199.2"); // rps discounts 320->213
  assert.equal(rank.masque.at(-1).addr, "162.159.198.2"); // refused last
  assert.equal(pickPhoneEdges(r).masque.h3.addr, "162.159.199.2");
});
test("dead-edge memory + ISP port learning plan", () => {
  const now = Date.now();
  const prof = learnProfile([
    { kind:"masque", addr:"162.159.198.1", port:8095, ms:1800, outcome:"timeout" },
    { kind:"masque", addr:"162.159.198.2", port:443, ms:100, outcome:"answered" },
    { kind:"wg", addr:"162.159.192.1", port:2408, ms:1800, outcome:"timeout" },
  ], null, now);
  const plan = planFromProfile(prof, now);
  assert.ok(plan.skip.includes("masque|162.159.198.1|8095"));
  assert.equal(plan.portOrder[0], 443); // allowed port first
  // revived edge leaves dead list; stale dead expires
  const prof2 = learnProfile(
    [{ kind:"masque", addr:"162.159.198.1", port:8095, ms:90, outcome:"answered" }],
    prof, now);
  assert.ok(!planFromProfile(prof2, now).skip.some((k) => k.includes("8095")));
  assert.equal(planFromProfile(prof, now + 8 * 24 * 3600_000).skip.length, 0);
});
test("probePlan auth + re-probe button present", async () => {
  const store = new Map();
  const fakeRedis = async (url, opts) => ({ ok: true, json: async () =>
    JSON.parse(opts.body).map(([op, k, v]) => {
      if (op === "SET") { store.set(k, v); return { result: "OK" }; }
      return { result: store.get(k) ?? null };
    }) });
  const env = { BOT_TOKEN: "tok", ADMIN_IDS: "42",
    UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };
  assert.equal((await probePlan(env, { initData: "x" }, fakeRedis)).status, 401);
  await acceptProbe(env, { initData: initData("tok", 42), results: [
    { kind:"masque", addr:"162.159.198.1", port:8095, ms:1800, outcome:"timeout" },
    { kind:"masque", addr:"162.159.198.2", port:443, ms:100, outcome:"answered" },
  ] }, fakeRedis);
  const plan = await probePlan(env, { initData: initData("tok", 42) }, fakeRedis);
  assert.equal(plan.ok, true);
  assert.ok(plan.skip.includes("masque|162.159.198.1|8095"));
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../lib/bot.js", import.meta.url), "utf8"),
    /FPWG not connecting\? Re-probe/);
  assert.match(readFileSync(new URL("../public/probe.html", import.meta.url), "utf8"),
    /Burst speed test/);
});

import { claimProbe, settleProbe } from "../lib/probe.js";
import { fetchFreeportMasqueEdges } from "../lib/freeport.js";
const fakeRedisStore = () => {
  const store = new Map();
  const fn = async (url, opts) => ({ ok: true, json: async () =>
    JSON.parse(opts.body).map(([op, k, v, nx]) => {
      if (op === "SET" && nx === "NX" && store.has(k)) return { result: null };
      if (op === "SET") { store.set(k, v); return { result: "OK" }; }
      if (op === "DEL") { store.delete(k); return { result: 1 }; }
      return { result: store.get(k) ?? null };
    }) });
  return { store, fn };
};
const probeEnv = { BOT_TOKEN: "tok", ADMIN_IDS: "42",
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };

test("probe never dead-ends: all-timeout/empty/malformed -> Freeport fallback", async () => {
  for (let round = 0; round < 3; round++) {
    const { fn } = fakeRedisStore();
    const allDead = PROBE_CANDIDATES.map((c) => ({ ...c, ms: 1800, outcome: "timeout" }));
    for (const results of [allDead, [], "garbage", null,
        [{ kind: "wg", addr: "8.8.8.8", port: 1, ms: 1 }]]) {
      const r = await acceptProbe(probeEnv,
        { initData: initData("tok", 42), results }, fn);
      assert.equal(r.ok, true);
      assert.equal(r.edges, null); // handleUsque -> Freeport/default
      assert.equal(r.fallback, true);
    }
    const explicit = await acceptProbe(probeEnv,
      { initData: initData("tok", 42), results, fallback: true }, fn);
    assert.equal(explicit.fallback, true);
    // auth failure is the only rejection
    assert.equal((await acceptProbe(probeEnv,
      { initData: "x", results: [] }, fn)).status, 401);
  }
});

test("probeId idempotency: claimed -> pending -> done duplicate; fail releases", async () => {
  for (let round = 0; round < 3; round++) {
    const { fn } = fakeRedisStore();
    assert.equal(await claimProbe(probeEnv, 42, "probe-abc123", fn), "claimed");
    assert.equal(await claimProbe(probeEnv, 42, "probe-abc123", fn), "pending");
    await settleProbe(probeEnv, 42, "probe-abc123", true, fn);
    assert.equal(await claimProbe(probeEnv, 42, "probe-abc123", fn), "duplicate");
    assert.equal(await claimProbe(probeEnv, 42, "probe-def456", fn), "claimed");
    await settleProbe(probeEnv, 42, "probe-def456", false, fn);
    assert.equal(await claimProbe(probeEnv, 42, "probe-def456", fn), "claimed");
    // Redis down -> unavailable (proceed, availability over dedupe)
    const down = async () => { throw new Error("down"); };
    assert.equal(await claimProbe(probeEnv, 42, "probe-xyz789", down), "unavailable");
    assert.equal(await claimProbe(probeEnv, 42, "bad id!", fn), "unavailable");
  }
});

test("freeport fetch retries transient failure, then falls back null", async () => {
  const seen = new Set();
  const flaky = async (url) => {
    if (!seen.has(url)) { seen.add(url); throw new Error("boom"); }
    return { ok: true, json: async () => ({ edges: [
      { addr: "162.159.198.2", port: 443 }] }) };
  };
  const edges = await fetchFreeportMasqueEdges(flaky);
  assert.equal(edges.h3.addr, "162.159.198.2");
  const down = async () => { throw new Error("down"); };
  assert.equal(await fetchFreeportMasqueEdges(down), null); // default fallback
});

test("probe.html recovery: timeout helper, submit retry, fallback button", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../public/probe.html", import.meta.url), "utf8");
  assert.match(html, /function fetchT/);
  assert.match(html, /attempt < 4/); // submit auto-retry
  assert.match(html, /Generate now \(Freeport edges\)/);
  assert.match(html, /probeId/);
  assert.match(html, /No edge answered — generating with Freeport/);
  assert.doesNotMatch(html, /Use \/fpwg/); // old dead-end text gone
});
