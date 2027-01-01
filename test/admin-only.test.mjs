import { test } from "node:test";
import assert from "node:assert/strict";
import { handleUpdate, mainMenu } from "../lib/bot.js";
import { claimMonthly, releaseMonthly, MONTH_MS } from "../lib/ratelimit.js";
import { recordIssuance } from "../lib/admin.js";

const env = { BOT_TOKEN: "TEST", ADMIN_IDS: "42",
  UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "x" };
const msg = (id, text) => ({ message: { chat: { id: 7, type: "private" }, from: { id }, text } });
const cb = (id, data) => ({ callback_query: { id: "q", data, from: { id },
  message: { chat: { id: 7, type: "private" }, message_id: 5 } } });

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

test("non-admin: limited menu, Admin button warns only, no panel/data", async () => {
  for (let round = 0; round < 3; round++) {
    const { fetchImpl, calls } = fakeAll();
    assert.equal(await handleUpdate(msg(99, "/start"), env, fetchImpl), true);
    const start = calls.at(-1)[1];
    assert.match(start.text, /1 key\/month/);
    const flat = start.reply_markup.inline_keyboard.flat();
    const labels = flat.map((b) => b.text).join(" ");
    assert.match(labels, /Generate MYWG \+ FPWG/);
    assert.ok(!/Subscriptions/.test(labels)); assert.match(labels, /My Keys/);
    assert.ok(!/Admin/.test(labels)); // separate keyboard: no admin buttons
    assert.ok(!/More|Website|Node stats/.test(labels)); assert.match(labels,/Open MySub App/);
    assert.ok(JSON.stringify(mainMenu(true)).includes("More")); // admin unchanged
    // Subscriptions removed for non-admins: stale tap/command warns only
    for (const data of ["sub", "country", "cc:SG"]) {
      const before = calls.length;
      await handleUpdate(cb(99, data), env, fetchImpl);
      const fresh = calls.slice(before);
      assert.equal(fresh.length, 1, data);
      assert.equal(fresh[0][1].text, "Only admin has access", data);
    }
    await handleUpdate(msg(99, "/sub"), env, fetchImpl);
    assert.equal(calls.at(-1)[1].text, "Only admin has access");
    await handleUpdate(msg(99, "/country SG"), env, fetchImpl);
    assert.equal(calls.at(-1)[1].text, "Only admin has access");
    // Admin-related buttons/commands: warning only, nothing rendered
    for (const data of ["adm:home", "adm:stats", "adm:settings", "adm:srv:reset", "more", "stats"]) {
      const before = calls.length;
      await handleUpdate(cb(99, data), env, fetchImpl);
      const fresh = calls.slice(before);
      assert.equal(fresh.length, 1, data); // toast only
      assert.equal(fresh[0][1].text, "Only admin has access", data);
    }
    for (const text of ["/admin", "/terminateall yes", "/stats", "/myid", "/server", "/toggle mywg"]) {
      await handleUpdate(msg(99, text), env, fetchImpl);
      assert.equal(calls.at(-1)[1].text, "Only admin has access", text);
      assert.equal(calls.at(-1)[1].reply_markup, undefined, text);
    }
  }
});

test("non-admin /start: Mini App + chat fallback keyboard", async () => {
  for (let round = 0; round < 3; round++) {
    const { fetchImpl, calls } = fakeAll();
    assert.equal(await handleUpdate(msg(99, "/start"), env, fetchImpl), true);
    const kb = calls.at(-1)[1].reply_markup.inline_keyboard;
    assert.deepEqual(kb.map((r) => r.map((b) => [b.text, b.callback_data || b.web_app?.url])), [
      [["📱 Open MySub App", "https://mysub-bot.vercel.app/app.html"]],
      [["🚀 Generate MYWG + FPWG", "fpwg"], ["🧾 My Keys", "adm:list"]],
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
  assert.ok(last.reply_markup.inline_keyboard.flat().length >= 4);
  assert.ok(!JSON.stringify(last.reply_markup).includes("web_app"));
});

test("non-admin My Keys: own only, no admin controls", async () => {
  const { fetchImpl, calls } = fakeAll();
  const mine = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 99, endpoint: "masque" }, fetchImpl);
  const theirs = await recordIssuance(env,
    { type: "mywg-hiddify", userId: 123, endpoint: "masque" }, fetchImpl);
  await handleUpdate(msg(99, "/keys"), env, fetchImpl);
  const list = calls.at(-1)[1];
  assert.match(list.text, /My Keys/);
  assert.ok(JSON.stringify(list.reply_markup).includes(mine));
  assert.ok(!JSON.stringify(list.reply_markup).includes(theirs));
  assert.ok(!/Terminate|Admin|Delete/.test(JSON.stringify(list.reply_markup)));
  await handleUpdate(cb(99, `adm:view:${theirs}`), env, fetchImpl);
  assert.match(calls.at(-1)[1].text, /not found/);
  await handleUpdate(cb(99, `adm:view:${mine}`), env, fetchImpl);
  assert.ok(!/Terminate|Ban|Delete|Limit/.test(
    JSON.stringify(calls.at(-1)[1].reply_markup)));
});

test("fail-closed: ADMIN_IDS unset = nobody", async () => {
  const { fetchImpl, calls } = fakeAll();
  assert.equal(await handleUpdate(msg(42, "/start"), { BOT_TOKEN: "T" }, fetchImpl), true);
  assert.equal(calls.at(-1)[1].text, "Only admin has access");
});

test("admin: normal routes + /myid still work", async () => {
  const { fetchImpl, calls } = fakeAll();
  assert.equal(await handleUpdate(msg(42, "/start"), env, fetchImpl), true);
  assert.ok(JSON.stringify(calls.at(-1)[1].reply_markup).includes("Admin"));
  assert.equal(await handleUpdate(msg(42, "/myid"), env, fetchImpl), true);
  assert.match(calls.at(-1)[1].text, /42/);
});

test("non-admin generation blocked after monthly claim, next date shown", async () => {
  const { fetchImpl, calls } = fakeAll();
  const { handleUsque } = await import("../lib/bot.js");
  assert.equal((await claimMonthly(99, env, fetchImpl)).ok, true);
  const ok = await handleUsque({ chatId: 7, chatType: "private", userId: 99 },
    env, fetchImpl, "mywg");
  assert.equal(ok, false);
  const texts = calls.map(([, b]) => b?.text || "").join("\n");
  assert.match(texts, /Monthly limit: 1 key per month\. Next key:/);
  assert.match(texts, /Asia\/Yangon/);
});
