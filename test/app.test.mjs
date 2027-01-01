import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { handleApp } from "../lib/app.js";
import { mainMenu, MINI_APP_URL } from "../lib/bot.js";
import { recordIssuance, getIssuance } from "../lib/admin.js";
import { _resetCooldowns } from "../lib/ratelimit.js";

const env = { BOT_TOKEN: "123:test", ADMIN_IDS: "42" };
function initData(id) {
  const p = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "T" }),
  });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}
const noFetch = async () => { throw new Error("offline"); };

test("mini app: signed initData required, roles separated", async () => {
  assert.equal((await handleApp(env, { action: "me" }, noFetch)).status, 401);
  assert.equal((await handleApp(env, { action: "me", initData: "x" }, noFetch)).status, 401);
  const user = await handleApp(env, { action: "me", initData: initData(7) }, noFetch);
  assert.deepEqual([user.json.admin, user.json.limit], [false, "1 key / month"]);
  const adm = await handleApp(env, { action: "me", initData: initData(42) }, noFetch);
  assert.deepEqual([adm.json.admin, adm.json.limit], [true, "unlimited"]);
  // non-admin admin routes: warning only
  for (const action of ["subscriptions", "admin-settings", "admin-global",
      "admin-stats", "admin-action"]) {
    const r = await handleApp(env, { action, initData: initData(7), id: "abcd1234", op: "delete" }, noFetch);
    assert.equal(r.status, 403); assert.equal(r.json.error, "Only admin has access");
  }
});

test("mini app: page + chat is Open App only, both roles", async () => {
  assert.equal(MINI_APP_URL, "https://mysub-bot.vercel.app/app.html");
  for (const admin of [true, false]) {
    const flat = mainMenu(admin).inline_keyboard.flat();
    assert.equal(flat.length, admin ? 1 : 2, "launcher (+Buy More non-admin)");
    assert.equal(flat[0].text, ">_ Open MySub App");
    assert.equal(flat[0].web_app?.url, MINI_APP_URL);
    assert.equal(flat[0].style, "success");
    assert.ok(!/Generate|My Keys|Subscriptions|Admin|More/.test(flat[0].text));
  }
  assert.equal(mainMenu(false).inline_keyboard.flat()[1].url, "https://t.me/user_8372602610");
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  for (const s of ["telegram-web-app.js", "/api/app", "Probe + generate",
    "Copy Hiddify link", "Copy Shadowrocket link", "My Keys", "Admin Keys",
    "Non-admin Keys", "initData", "#050805", "#00ff66", 'id="ascii"', "mysub --probe --generate", "prefers-reduced-motion",
    '"tab-admin","tab-subs","ownerRow","counts"', "Only admin has access"])
    assert.ok(html.includes(s), s);
});

test("app actions: plan/generate/keys/recopy/admin ops end-to-end", async () => {
  _resetCooldowns();
  const pin = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ type: "spki", format: "pem" });
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("freeport-edge-board")) {
      const p = new URL(u).searchParams.get("p");
      const edge = p === "wireguard" ? { addr: "162.159.192.84", port: 1701 }
        : p === "masque-h3" ? { addr: "162.159.198.1", port: 4500 }
        : { addr: "162.159.198.114", port: 8095 };
      return { ok: true, json: async () => ({ edges: [edge] }) };
    }
    if (u.includes("api.cloudflareclient.com")) {
      if (opts.method === "DELETE")
        return { ok: true, status: 200, json: async () => ({}) };
      if (u.includes("v0a5641")) return { ok: true, json: async () => ({
        id: "wg1", token: "wgtok", config: {
          client_id: Buffer.from([1, 2, 3]).toString("base64"),
          interface: { addresses: { v4: "172.16.0.2/32" } },
          peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=" }] } }) };
      return opts.method === "POST"
        ? { ok: true, json: async () => ({ id: "dev1", token: "tok" }) }
        : { ok: true, json: async () => ({ id: "dev1", config: {
            interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
            peers: [{ public_key: pin,
              endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" } }] } }) };
    }
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) || sets.delete(a[0]) ||
        hashes.delete(a[0]) ? 1 : 0;
      else if (op === "PTTL") result = kv.has(a[0]) ? 30 * 86_400_000 : -2;
      else if (op === "INCR") { result = Number(kv.get(a[0]) || 0) + 1; kv.set(a[0], String(result)); }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "ZREVRANGE") result = [...(zsets.get(a[0]) || new Map())]
        .sort((x, y) => y[1] - x[1]).slice(Number(a[1]), Number(a[2]) + 1).map(([m]) => m);
      else if (op === "ZCOUNT") result = [...(zsets.get(a[0])?.values() || [])]
        .filter((v) => v >= Number(a[1]) && (a[2] === "+inf" || v <= Number(a[2]))).length;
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
      else if (op === "EXPIRE") result = 1;
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  const appEnv = { ...env, UPSTASH_REDIS_REST_URL: "https://redis.example",
    UPSTASH_REDIS_REST_TOKEN: "x",
    REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
  const call = (id, body) => handleApp(appEnv, { initData: initData(id), ...body }, fetchImpl);

  const plan = await call(7, { action: "plan" });
  assert.equal(plan.status, 200); assert.ok(Array.isArray(plan.json.skip));

  // Admin generate (Freeport fallback) + probeId duplicate dedupe.
  const gen = await call(42, { action: "generate", results: [],
    fallback: true, probeId: "probe-test-1" });
  assert.equal(gen.status, 200, JSON.stringify(gen.json));
  assert.match(gen.json.name, /^SUB\d{2,}[A-Z]{2}$/);
  assert.match(gen.json.hiddify, /\/s\/[A-Za-z0-9_-]{40,}$/);
  assert.equal(gen.json.shadowrocket, gen.json.hiddify + "?format=sr");
  const dup = await call(42, { action: "generate", results: [],
    fallback: true, probeId: "probe-test-1" });
  assert.deepEqual([dup.status, dup.json.duplicate], [200, true]);

  // Non-admin generate once; second in same month blocked.
  const userGen = await call(7, { action: "generate", results: [],
    fallback: true, probeId: "probe-test-2" });
  assert.equal(userGen.status, 200, JSON.stringify(userGen.json));
  _resetCooldowns();
  const again = await call(7, { action: "generate", results: [],
    fallback: true, probeId: "probe-test-3" });
  assert.equal(again.status, 502);
  assert.match(again.json.error, /Monthly limit: 1 key per month/);

  const keys = await call(42, { action: "keys", owner: "admin" });
  assert.equal(keys.json.counts.admin.total, 1);
  assert.equal(keys.json.counts.user.total, 1);
  const genId = keys.json.keys[0].id;
  const recopy = await call(42, { action: "recopy", id: genId });
  assert.equal(recopy.json.hiddify, gen.json.hiddify);
  assert.equal(recopy.json.shadowrocket, gen.json.shadowrocket);

  const stats = await call(42, { action: "admin-stats" });
  assert.equal(stats.status, 200); assert.equal(stats.json.stats.total, 2);
  const settings = await call(42, { action: "admin-settings" });
  assert.equal(settings.json.server.endpointMode, "fixed");
  assert.equal(settings.json.dead, 0);

  // Global ops: toggle off/on, default expiry, reset, unban-all.
  for (const body of [{ op: "toggle", service: "mywg" },
      { op: "toggle", service: "mywg" }, { op: "setexp", days: 7 },
      { op: "reset" }, { op: "unbanall" }]) {
    const r = await call(42, { action: "admin-global", ...body });
    assert.deepEqual([r.status, r.json.ok], [200, true], JSON.stringify(body));
  }
  assert.equal((await call(42, { action: "admin-global", op: "nope" })).status, 400);

  // Per-key ops on a fresh recorded key.
  const id = await recordIssuance(appEnv, { type: "combined", userId: 42,
    endpoint: "masque", account: { id: "dev-9", token: "tok", apiVersion: "v0a5641" },
    copyBlocks: [{ kind: "masque", content: "masque://x" }] }, fetchImpl);
  const act = (body) => call(42, { action: "admin-action", id, ...body });
  assert.equal((await act({ op: "limit", days: 7 })).json.ok, true);
  let item = await getIssuance(appEnv, id, fetchImpl);
  assert.ok(item.expires_at > Date.now() + 6 * 86_400_000);
  assert.equal((await act({ op: "extend" })).json.ok, true);
  item = await getIssuance(appEnv, id, fetchImpl);
  assert.ok(item.expires_at > Date.now() + 36 * 86_400_000);
  assert.equal((await act({ op: "unlimit" })).json.ok, true);
  assert.equal((await getIssuance(appEnv, id, fetchImpl)).expires_at, null);
  assert.equal((await act({ op: "endpoint", value: "162.159.198.5:8443" })).json.ok, true);
  assert.equal((await getIssuance(appEnv, id, fetchImpl)).endpoint, "162.159.198.5:8443");
  assert.equal((await act({ op: "ban" })).json.ok, true);
  assert.equal((await getIssuance(appEnv, id, fetchImpl)).banned, true);
  assert.equal((await act({ op: "unban" })).json.ok, true);
  assert.equal((await getIssuance(appEnv, id, fetchImpl)).banned, false);
  assert.equal((await act({ op: "expire" })).json.ok, true);
  assert.equal((await getIssuance(appEnv, id, fetchImpl)).status, "expired");
  assert.equal((await act({ op: "nope" })).status, 400);
  assert.equal((await call(42, { action: "admin-action",
    id: "deadbeef", op: "delete" })).status, 404);
  // Cleanup removes the expired record; terminate + delete the rest.
  const cleanup = await call(42, { action: "admin-global", op: "cleanup" });
  assert.equal(cleanup.json.ok, true);
  assert.equal(await getIssuance(appEnv, id, fetchImpl), null);
  const userKeys = await call(42, { action: "keys", owner: "user" });
  const userId = userKeys.json.keys[0].id;
  assert.equal((await call(42, { action: "admin-action",
    id: userId, op: "terminate" })).json.ok, true);
  assert.equal((await getIssuance(appEnv, userId, fetchImpl)).status, "terminated");
  assert.equal((await call(42, { action: "admin-action",
    id: genId, op: "delete" })).json.ok, true);
  assert.equal(await getIssuance(appEnv, genId, fetchImpl), null);
  assert.equal((await call(42, { action: "bogus" })).status, 400);
});
