import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleUpdate, mainMenu } from "../lib/bot.js";
import { handleApp } from "../lib/app.js";
import { claimMonthly, releaseMonthly, MONTH_MS } from "../lib/ratelimit.js";
import { recordIssuance } from "../lib/admin.js";

const env = { BOT_TOKEN: "TEST", ADMIN_IDS: "42",
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };
const msg = (id, text) => ({ message: { chat: { id: 7, type: "private" }, from: { id }, text } });
const cb = (id, data) => ({ callback_query: { id: "q", data, from: { id },
  message: { chat: { id: 7, type: "private" }, message_id: 5 } } });
function initData(id) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "T" }) });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}
const onlyOpen = (markup, admin = false) => assert.deepEqual(
  markup.inline_keyboard.flat().map((b) => b.text),
  admin ? [">_ Open MySub App"] : [">_ Open MySub App", "Buy More"]);

function fakeAll() {
  const kv = new Map(), zsets = new Map(), calls = [];
  const fetchImpl = async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : null;
    if (String(url).includes("api.telegram.org")) {
      calls.push([url, body]);
      return { ok: true, json: async () => ({ ok: true, result: { message_id: 9 } }) };
    }
    const out = body.map(([op, ...a]) => {
      let result = null;
      if (op === "SET") {
        if (a.includes("NX") && kv.has(a[0])) result = null;
        else { kv.set(a[0], a[1]); result = "OK"; }
      }
      else if (op === "GET") result = kv.get(a[0]) ?? null;
      else if (op === "DEL") result = kv.delete(a[0]) ? 1 : 0;
      else if (op === "PTTL") result = kv.has(a[0]) ? MONTH_MS : -2;
      else if (op === "INCR") { result = Number(kv.get(a[0]) || 0) + 1; kv.set(a[0], String(result)); }
      else if (op === "INCRBY") { result = Number(kv.get(a[0]) || 0) + Number(a[1]); kv.set(a[0], String(result)); }
      else if (op === "EXPIRE") result = 1;
      else if (op === "ZADD") { if (!zsets.has(a[0])) zsets.set(a[0], new Map());
        zsets.get(a[0]).set(a[2], a[1]); result = 1; }
      else if (op === "ZRANGE") result = [...(zsets.get(a[0])?.keys() || [])];
      else if (op === "HINCRBY") result = 1;
      else if (op === "SISMEMBER") result = 0;
      return { result };
    });
    return { ok: true, json: async () => out };
  };
  return { fetchImpl, kv, calls };
}

test("monthly claim: 1 per 30 days, nextAt, release, fail-closed", async () => {
  const { fetchImpl } = fakeAll();
  const now = Date.UTC(2026, 11, 31);
  assert.equal(MONTH_MS, 30 * 86_400_000);
  assert.equal((await claimMonthly(99, env, fetchImpl, now)).ok, true);
  const second = await claimMonthly(99, env, fetchImpl, now + 1000);
  assert.equal(second.ok, false); assert.equal(second.reason, "monthly");
  assert.equal(second.nextAt, now + MONTH_MS);
  assert.equal((await claimMonthly(100, env, fetchImpl, now)).ok, true); // other user
  await releaseMonthly(99, env, fetchImpl);
  assert.equal((await claimMonthly(99, env, fetchImpl, now)).ok, true);
  assert.equal((await claimMonthly(99, { BOT_TOKEN: "T" }, fetchImpl, now)).reason,
    "unavailable"); // no Redis = fail-closed
});

test("non-admin: Open App only, admin taps/commands warn only, no panel/data", async () => {
  for (let round = 0; round < 3; round++) {
    const { fetchImpl, calls } = fakeAll();
    assert.equal(await handleUpdate(msg(99, "/start"), env, fetchImpl), true);
    const start = calls.at(-1)[1];
    assert.match(start.text, /All controls are in the app/);
    assert.match(start.text, /1 key\/month/);
    onlyOpen(start.reply_markup);
    assert.equal(mainMenu(false).inline_keyboard.flat()[1].text, "Buy More");
    // Stale admin/subscription callbacks: toast + rendered warning,
    // both "Only admin has access", Open App button only, no data.
    for (const data of ["sub", "country", "cc:SG", "adm:home", "adm:stats",
        "adm:settings", "adm:srv:reset", "adm:list", "more", "stats"]) {
      const before = calls.length;
      await handleUpdate(cb(99, data), env, fetchImpl);
      const fresh = calls.slice(before);
      assert.equal(fresh.length, 2, data); // answerCallbackQuery + tab edit
      assert.ok(fresh[0][0].endsWith("/answerCallbackQuery"), data);
      assert.equal(fresh[0][1].text, "Only admin has access", data);
      assert.equal(fresh[1][1].text, "Only admin has access", data);
      onlyOpen(fresh[1][1].reply_markup);
    }
    for (const text of ["/sub", "/country SG", "/admin", "/terminateall yes",
        "/stats", "/myid", "/server", "/toggle mywg", "/keys", "/recopy"]) {
      await handleUpdate(msg(99, text), env, fetchImpl);
      assert.equal(calls.at(-1)[1].text, "Only admin has access", text);
      onlyOpen(calls.at(-1)[1].reply_markup);
    }
    // Non-admin generation/keys live in app: chat commands just launch it.
    for (const text of ["/mywg", "/fpwg", "/help"]) {
      await handleUpdate(msg(99, text), env, fetchImpl);
      assert.match(calls.at(-1)[1].text, /All controls are in the app/, text);
      onlyOpen(calls.at(-1)[1].reply_markup);
    }
  }
});

test("non-admin /start: Open MySub App button only", async () => {
  for (let round = 0; round < 3; round++) {
    const { fetchImpl, calls } = fakeAll();
    assert.equal(await handleUpdate(msg(99, "/start"), env, fetchImpl), true);
    const kb = calls.at(-1)[1].reply_markup.inline_keyboard;
    assert.deepEqual(kb.map((r) => r.map((b) => [b.text, b.callback_data || b.web_app?.url || b.url])), [
      [[">_ Open MySub App", "https://mysub-bot.vercel.app/app.html"]],
      [["Buy More", "https://t.me/user_8372602610"]],
    ]);
  }
});

test("keyboard fallback: Telegram rejecting style/web_app still delivers buttons", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : null;
    if (String(url).includes("api.telegram.org")) {
      calls.push(body);
      const kb = JSON.stringify(body.reply_markup || {});
      const bad = kb.includes('"style"') || kb.includes("web_app");
      return { ok: !bad, json: async () => bad
        ? { ok: false, description: "Bad Request: button type invalid" }
        : { ok: true, result: { message_id: 9 } } };
    }
    return { ok: true, json: async () => [{ result: null }] };
  };
  assert.equal(await handleUpdate(msg(42, "/start"), env, fetchImpl), true);
  const last = calls.at(-1);
  // styled+web_app rejected -> unstyled retry -> url downgrade: still delivered
  assert.equal(calls.length, 4); // setChatMenuButton + 3 message attempts
  assert.deepEqual(last.reply_markup.inline_keyboard.flat().map((b) => b.text),
    [">_ Open MySub App"]);
  assert.equal(last.reply_markup.inline_keyboard.flat()[0].url,
    "https://mysub-bot.vercel.app/app.html");
  assert.ok(!JSON.stringify(last.reply_markup).includes("web_app"));
  assert.ok(!JSON.stringify(last.reply_markup).includes('"style"'));
});

test("non-admin app My Keys: own only, no admin controls; chat /keys warns", async () => {
  const { fetchImpl, calls } = fakeAll();
  const mine = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 99, endpoint: "masque" }, fetchImpl);
  const theirs = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 123, endpoint: "masque" }, fetchImpl);
  const r = await handleApp(env, { action: "keys", initData: initData(99) }, fetchImpl);
  assert.equal(r.status, 200); assert.equal(r.json.admin, false);
  assert.deepEqual(r.json.keys.map((k) => k.id), [mine]);
  assert.ok(!JSON.stringify(r.json).includes(theirs));
  assert.equal(r.json.keys[0].owner, "user");
  // owner sections are admin-only in the app too: non-admin owner= is ignored
  const r2 = await handleApp(env,
    { action: "keys", owner: "admin", initData: initData(99) }, fetchImpl);
  assert.deepEqual(r2.json.keys.map((k) => k.id), [mine]);
  // recopy of someone else's key: not found, no link
  const rc = await handleApp(env,
    { action: "recopy", id: theirs, initData: initData(99) }, fetchImpl);
  assert.equal(rc.status, 404);
  for (const action of ["subscriptions", "admin-settings", "admin-global",
      "admin-stats", "admin-action"]) {
    const d = await handleApp(env, { action, id: mine, op: "delete",
      initData: initData(99) }, fetchImpl);
    assert.deepEqual([d.status, d.json.error], [403, "Only admin has access"], action);
  }
  await handleUpdate(msg(99, "/keys"), env, fetchImpl);
  assert.equal(calls.at(-1)[1].text, "Only admin has access");
  onlyOpen(calls.at(-1)[1].reply_markup);
});

test("fail-closed: ADMIN_IDS unset = nobody", async () => {
  const { fetchImpl, calls } = fakeAll();
  assert.equal(await handleUpdate(msg(42, "/start"), { BOT_TOKEN: "T" }, fetchImpl), true);
  assert.equal(calls.at(-1)[1].text, "Only admin has access");
});

test("admin chat: Open App only too (panel is in the app)", async () => {
  const { fetchImpl, calls } = fakeAll();
  for (const text of ["/start", "/myid", "/admin", "/keys", "/stats", "/mywg"]) {
    assert.equal(await handleUpdate(msg(42, text), env, fetchImpl), true, text);
    assert.match(calls.at(-1)[1].text, /All controls are in the app/, text);
    assert.ok(!/1 key\/month/.test(calls.at(-1)[1].text), text);
    onlyOpen(calls.at(-1)[1].reply_markup, true);
  }
  const me = await handleApp(env, { action: "me", initData: initData(42) }, fetchImpl);
  assert.deepEqual([me.json.admin, me.json.limit], [true, "unlimited"]);
});

test("non-admin generation blocked after monthly claim, next date shown", async () => {
  const { fetchImpl, calls } = fakeAll();
  const { handleUsque } = await import("../lib/bot.js");
  assert.equal((await claimMonthly(99, env, fetchImpl)).ok, true);
  const state = {};
  const ok = await handleUsque({ chatId: 7, chatType: "private", userId: 99 },
    env, fetchImpl, "combined", { silentChat: true, state });
  assert.equal(ok, false);
  assert.equal(state.failed, true);
  assert.match(state.reason, /Monthly limit: 1 key per month\. Next key:/);
  assert.match(state.reason, /Asia\/Yangon/);
  assert.equal(calls.length, 0, "silentChat: nothing sent to chat");
});
