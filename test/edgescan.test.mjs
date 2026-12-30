import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeCandidates, rankEdges, scanEdges, bestEdgeEndpoint,
  scanAndStore, getEdgeScan, myBestEndpoint, EDGE_SCAN_STALE_MS }
  from "../lib/edgescan.js";
import { validateServerField, setServerSetting, getServerSettings }
  from "../lib/admin.js";
import { serverEditorMessage } from "../lib/bot.js";

function fakeRedis() {
  const kv = new Map(), hashes = new Map();
  const fetchImpl = async (url, opts) => {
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
const env = { ADMIN_IDS: "111", BOT_TOKEN: "t",
  UPSTASH_REDIS_REST_URL: "https://r.example", UPSTASH_REDIS_REST_TOKEN: "x" };

test("candidates cover WG ranges, engage, MASQUE", () => {
  const c = edgeCandidates();
  assert.ok(c.some((x) => x.host === "engage.cloudflareclient.com"));
  assert.ok(c.some((x) => x.host.startsWith("162.159.192.")));
  assert.ok(c.some((x) => x.host.startsWith("188.114.99.")));
  assert.deepEqual(c.filter((x) => x.kind === "masque").map((x) => x.host),
    ["162.159.198.1", "162.159.198.2"]);
});

test("ranking: reachable lowest latency first, unreachable last", () => {
  const r = rankEdges([
    { host: "162.159.192.1", kind: "wg", port: 443, latencyMs: 90 },
    { host: "162.159.193.1", kind: "wg", port: 443, latencyMs: null },
    { host: "162.159.194.1", kind: "wg", port: 443, latencyMs: 12 },
  ]);
  assert.deepEqual(r.map((x) => x.host),
    ["162.159.194.1", "162.159.192.1", "162.159.193.1"]);
  assert.equal(bestEdgeEndpoint(r), "162.159.194.1:2408");
});

test("best excludes MASQUE + out-of-range, engage fallback shape", () => {
  assert.equal(bestEdgeEndpoint([
    { host: "162.159.198.1", kind: "masque", port: 443, latencyMs: 1 },
    { host: "8.8.8.8", kind: "wg", port: 443, latencyMs: 2 },
    { host: "engage.cloudflareclient.com", kind: "wg", port: 443, latencyMs: 50 },
  ]), "engage.cloudflareclient.com:2408");
  assert.equal(bestEdgeEndpoint([]), null);
});

test("scan with injected probe + store + fresh/stale fallback", async () => {
  const { fetchImpl } = fakeRedis();
  const probe = async (host) => host === "162.159.195.10" ? 5
    : host.startsWith("162.159.198") ? 1 : 80;
  const rec = await scanAndStore(env, { probe, fetchImpl, now: 1_000_000 });
  assert.equal(rec.best, "162.159.195.10:2408"); // MASQUE 1ms excluded
  assert.equal((await getEdgeScan(env, fetchImpl)).best, rec.best);
  assert.equal(await myBestEndpoint(env, fetchImpl, 1_000_000 + 1000), rec.best);
  assert.equal(await myBestEndpoint(env, fetchImpl,
    1_000_000 + EDGE_SCAN_STALE_MS + 1), "engage.cloudflareclient.com:2408");
});

test("no scan stored -> engage fallback; scanEdges probe failure safe", async () => {
  const { fetchImpl } = fakeRedis();
  assert.equal(await myBestEndpoint(env, fetchImpl), "engage.cloudflareclient.com:2408");
  const r = await scanEdges({ probe: async () => { throw new Error("x"); },
    candidates: [{ host: "162.159.192.1", kind: "wg", ports: [443] }] });
  assert.equal(r[0].latencyMs, null);
});

test("mode mybest validates, persists, editor shows buttons", async () => {
  assert.equal(validateServerField("endpointMode", "mybest").value, "mybest");
  assert.equal(validateServerField("endpointMode", "bogus").ok, false);
  const { fetchImpl } = fakeRedis();
  await setServerSetting(env, "endpointMode", "mybest", fetchImpl);
  const sv = await getServerSettings(env, fetchImpl);
  assert.equal(sv.endpointMode, "mybest");
  const view = serverEditorMessage(sv, { at: 0, best: "162.159.195.10:2408" });
  const flat = view.reply_markup.inline_keyboard.flat().map((b) => b.text + "|" + b.callback_data);
  assert.ok(flat.some((t) => t.includes("🏆 My best edge ✓")));
  assert.ok(flat.some((t) => t.includes("🔍 Scan edges|adm:scanedges")));
  assert.ok(flat.some((t) => t.includes("Freeport best"))); // alternative kept
  assert.match(view.text, /My best/);
});
