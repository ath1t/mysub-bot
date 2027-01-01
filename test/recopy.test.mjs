import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync, createHmac } from "node:crypto";
import { recordIssuance, getCopyBlocks, attachCopyBlocks,
  terminateIssuance, deleteIssuance, setUserBan, userHash,
  validCopyBlocks } from "../lib/admin.js";
import { handleAdmin, handleUpdate, handleUsque } from "../lib/bot.js";
import { handleApp } from "../lib/app.js";

function fake() {
  const kv = new Map(), zsets = new Map(), sets = new Map(), hashes = new Map();
  const sent = []; let nextId = 900;
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.telegram.org")) {
      sent.push({ method: String(url).split("/").pop(), ...JSON.parse(opts.body) });
      return { ok: true, json: async () => ({ ok: true, result: { message_id: nextId++ } }) };
    }
    if (String(url).includes("api.cloudflareclient.com"))
      return { ok: true, status: 200, json: async () => ({}) };
    const cmds = JSON.parse(opts.body);
    const out = cmds.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) || sets.delete(a[0]) ? 1 : 0;
      else if (op === "INCR") { const n = Number(kv.get(a[0]) || 0) + 1;
        kv.set(a[0], String(n)); result = n; }
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], Number(a[1])); result = 1; }
      else if (op === "ZREM") result = zsets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "ZCOUNT") result = [...(zsets.get(a[0])?.values() || [])]
        .filter((s) => s >= Number(a[1]) && (a[2] === "+inf" || s <= Number(a[2]))).length;
      else if (op === "ZREVRANGE") result = [...(zsets.get(a[0]) || new Map())]
        .sort((x, y) => y[1] - x[1]).slice(0, Number(a[2]) + 1).map(([m]) => m);
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "ZRANGEBYSCORE") result = [];
      else if (op === "HINCRBY") { if (!hashes.has(a[0])) hashes.set(a[0], {});
        const h = hashes.get(a[0]); h[a[1]] = (h[a[1]] || 0) + Number(a[2]); result = h[a[1]]; }
      else if (op === "HGETALL") result = Object.entries(hashes.get(a[0]) || {})
        .flatMap(([k, v]) => [k, String(v)]);
      else if (op === "SADD") { if (!sets.has(a[0])) sets.set(a[0], new Set());
        sets.get(a[0]).add(a[1]); result = 1; }
      else if (op === "SREM") result = sets.get(a[0])?.delete(a[1]) ? 1 : 0;
      else if (op === "SISMEMBER") result = sets.get(a[0])?.has(a[1]) ? 1 : 0;
      else if (op === "SCARD") result = sets.get(a[0])?.size || 0;
      else if (op === "KEYS") result = [];
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv, sent };
}
const env = { ADMIN_IDS: "111", BOT_TOKEN: "t", WEBHOOK_SECRET: "s",
  UPSTASH_REDIS_REST_URL: "https://redis.example",
  UPSTASH_REDIS_REST_TOKEN: "tok",
  REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
const admin = { chatId: 1, userId: 111 };
const acct = { id: "dev-1", token: "tok", apiVersion: "v0a5641" };
const PASTE = "#profile-title: base64:TVlXRzAxQUE=\nmasque://secret-id?key=PRIVATEKEY";
const CONF = "[Interface]\nPrivateKey = PRIVATEKEY\n[Peer]\nEndpoint = 162.159.192.84:1701";

test("re-copy storage: ciphertext only, round-trip exact blocks", async () => {
  const { fetchImpl, kv } = fake();
  const id = await recordIssuance(env, { type: "mywg-hiddify", userId: 111,
    endpoint: "masque", account: acct,
    copyBlocks: [{ kind: "masque", content: PASTE }] }, fetchImpl);
  const stored = kv.get(`mysub:iss:${id}`);
  assert.ok(!stored.includes("PRIVATEKEY"), "no plaintext key in Redis");
  assert.ok(!stored.includes("masque://"), "no plaintext paste in Redis");
  const item = JSON.parse(stored);
  assert.match(item.copy, /^v1\./);
  const r = await getCopyBlocks(env, item.name, fetchImpl);
  assert.equal(r.ok, true);
  assert.deepEqual(r.blocks, [{ kind: "masque", content: PASTE }]);
  // wrong key cannot decrypt
  const bad = { ...env, REGISTRY_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
  assert.equal((await getCopyBlocks(bad, id, fetchImpl)).reason, "decrypt-failed");
  // no encryption key at record time => nothing stored
  const noKey = { ...env, REGISTRY_ENCRYPTION_KEY: undefined };
  const id2 = await recordIssuance(noKey, { type: "mywg-hiddify", userId: 111,
    endpoint: "masque", copyBlocks: [{ kind: "masque", content: PASTE }] }, fetchImpl);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${id2}`)).copy, undefined);
  assert.equal(validCopyBlocks([{ kind: "x", content: "y" }]), null);
  assert.equal(validCopyBlocks([]), null);
});

test("detail shows 📋 Re-copy link; tap re-sends subscription link", async () => {
  const { fetchImpl, sent } = fake();
  const id = await recordIssuance(env, { type: "fpwg", userId: 111,
    endpoint: "freeport", account: acct,
    copyBlocks: [{ kind: "wg", content: CONF }, { kind: "masque", content: PASTE }] },
    fetchImpl);
  await handleAdmin(admin, env, fetchImpl, `adm:view:${id}`);
  const view = sent.at(-1);
  const flat = view.reply_markup.inline_keyboard.flat();
  assert.ok(flat.some((b) => b.text === "📋 Re-copy link" &&
    b.callback_data === `adm:recopy:${id}`), "recopy button");
  sent.length = 0;
  await handleAdmin(admin, env, fetchImpl, `adm:recopy:${id}`);
  const blocks = sent.filter((m) => m.text?.includes("<pre>"));
  assert.equal(blocks.length, 1, "re-copy: 1 link in 1 message/tab");
  assert.equal(blocks[0].text.split("<pre>").length - 1, 2);
  assert.match(blocks[0].text, /ready to use/);
  assert.match(blocks[0].text, /mysub-bot\.vercel\.app\/s\/[A-Za-z0-9_-]{40,}/);
  assert.ok(!blocks[0].text.includes(CONF) && !blocks[0].text.includes(PASTE));
  assert.match(sent.at(-1).text, /ready to use/); // link IN the one tab, no confirmation message
  // one tab: second re-copy morphs same tab, no extra message
  const firstCopyId = 901; // view tab=900 morphed? ids sequential in fake
  sent.length = 0;
  await handleAdmin(admin, env, fetchImpl, `adm:recopy:${id}`);
  assert.equal(sent.filter((m) => m.text?.includes("<pre>")).length, 1,
    "still exactly 1 copy message");
  assert.equal(sent.filter((m) => m.method === "sendMessage").length, 0,
    "re-copy edits the one tab, sends nothing new");
});

test("old key without stored copy: unavailable, generate new", async () => {
  const { fetchImpl, sent } = fake();
  const id = await recordIssuance(env, { type: "mywg-hiddify", userId: 111,
    endpoint: "masque", account: acct }, fetchImpl); // pre-feature shape
  await handleAdmin(admin, env, fetchImpl, `adm:view:${id}`);
  const flat = sent.at(-1).reply_markup.inline_keyboard.flat();
  assert.ok(flat.some((b) => b.text === "📋 Re-copy (unavailable)"));
  sent.length = 0;
  await handleAdmin(admin, env, fetchImpl, `adm:recopy:${id}`);
  assert.match(sent.at(-1).text, /Re-copy unavailable/);
  assert.match(sent.at(-1).text, /Generate a new key/);
  assert.equal(sent.filter((m) => m.text?.includes("<pre>")).length, 0);
});

test("cleanup: terminate/expire/delete/ban remove stored copy", async () => {
  const { fetchImpl, kv } = fake();
  const mk = () => recordIssuance(env, { type: "mywg-hiddify", userId: 111,
    endpoint: "masque", account: acct,
    copyBlocks: [{ kind: "masque", content: PASTE }] }, fetchImpl);
  const a = await mk(), b = await mk(), c = await mk(), d = await mk();
  await terminateIssuance(env, a, fetchImpl); // also bans -> strips others
  assert.equal(JSON.parse(kv.get(`mysub:iss:${a}`)).copy, undefined, "terminate");
  assert.equal(JSON.parse(kv.get(`mysub:iss:${b}`)).copy, undefined, "ban via terminate");
  assert.equal((await getCopyBlocks(env, a, fetchImpl)).reason, "not-active");
  // fresh copies, then expire + delete + explicit ban
  await attachCopyBlocks(env, b, [{ kind: "masque", content: PASTE }], fetchImpl);
  await terminateIssuance(env, b, fetchImpl, { reason: "expired" });
  assert.equal(JSON.parse(kv.get(`mysub:iss:${b}`)).copy, undefined, "expire");
  await deleteIssuance(env, c, fetchImpl);
  assert.equal(kv.get(`mysub:iss:${c}`), undefined, "delete record gone");
  await attachCopyBlocks(env, d, [{ kind: "masque", content: PASTE }], fetchImpl);
  await setUserBan(env, userHash(111, env), true, fetchImpl);
  assert.equal(JSON.parse(kv.get(`mysub:iss:${d}`)).copy, undefined, "ban");
});

test("generation stores encrypted blocks; app recopy returns same link; chat Open App", async () => {
  const pin = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ type: "spki", format: "pem" });
  const { fetchImpl: redisFetch, kv, sent } = fake();
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.cloudflareclient.com")) {
      if (String(url).includes("v0a5641")) return { ok: true, json: async () => ({
        id: "wgdev", token: "wgtok", config: {
          client_id: Buffer.from([1, 2, 3]).toString("base64"),
          interface: { addresses: { v4: "172.16.0.2/32" } },
          peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=" }] } }) };
      return opts.method === "POST"
        ? { ok: true, json: async () => ({ id: "dev1", token: "tok" }) }
        : { ok: true, json: async () => ({ id: "dev1", config: {
            interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
            peers: [{ public_key: pin, endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" } }] } }) };
    }
    return redisFetch(url, opts);
  };
  const state = {};
  assert.equal(await handleUsque(
    { chatId: 1, chatType: "private", userId: 111 }, env, fetchImpl,
    "combined", { silentChat: true, state }), true);
  assert.match(state.subName, /^SUB\d{2,}[A-Z]{2}$/);
  assert.match(state.subUrl, /mysub-bot\.vercel\.app\/s\/[A-Za-z0-9_-]{40,}/);
  assert.equal(sent.filter((m) => m.text?.includes("<pre>")).length, 0,
    "silentChat: no link message in chat");
  const records = [...kv.entries()].filter(([k]) => /^mysub:iss:[0-9a-f]{8}$/.test(k));
  assert.equal(records.length, 1, "1 key per subscription");
  assert.equal(JSON.parse(records[0][1]).type, "combined");
  assert.equal(JSON.parse(records[0][1]).name, state.subName);
  for (const [, v] of records) {
    assert.ok(!v.includes("masque://"), "paste ciphertext only");
    assert.ok(!v.includes("wg://"), "Shadowrocket link ciphertext only");
    assert.ok(!v.includes("PrivateKey"), "no plaintext private key");
  }
  const id = records[0][0].split(":").at(-1);
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: 111, first_name: "T" }) });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  const r = await handleApp(env,
    { action: "recopy", id, initData: p.toString() }, fetchImpl);
  assert.equal(r.status, 200);
  assert.equal(r.json.name, state.subName);
  assert.equal(r.json.hiddify, state.subUrl,
    "re-copy returns the exact delivered subscription link");
  assert.equal(r.json.shadowrocket, state.subUrl + "?format=sr");
  // Chat /recopy + /mywg: Open App only, no link/code re-sent.
  sent.length = 0;
  for (const text of [`/recopy ${state.subName}`, "/mywg"]) {
    assert.equal(await handleUpdate({ message: { chat: { id: 1, type: "private" },
      from: { id: 111 }, text } }, env, fetchImpl), true, text);
    const shown = sent.filter((m) => m.text).at(-1);
    assert.match(shown.text, /All controls are in the app/, text);
    assert.deepEqual(shown.reply_markup.inline_keyboard.flat()
      .map((b) => b.text), [">_ Open MySub App"], text);
  }
  assert.equal(sent.filter((m) => m.text?.includes("<pre>")).length, 0);
});
