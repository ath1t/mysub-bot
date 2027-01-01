import test from "node:test";
import assert from "node:assert/strict";
import { handleUpdate } from "../lib/bot.js";

// Fake Telegram + Upstash: tab id persists in fake Redis.
function harness(harnessOpts = {}) {
  const calls = []; const kv = new Map(); let nextId = 555;
  const fetchImpl = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || "{}");
    if (url.includes("upstash")) {
      const results = body.map(([cmd, key, val]) => {
        if (cmd === "GET") return { result: kv.get(key) ?? null };
        if (cmd === "SET") { kv.set(key, val); return { result: "OK" }; }
        return { result: null };
      });
      return { ok: true, json: async () => results };
    }
    const method = url.split("/").pop();
    calls.push({ method, body });
    if (method === "editMessageText" && harnessOpts.editFails)
      return { ok: true, json: async () => ({ ok: false,
        description: "Bad Request: message to edit not found" }) };
    if (method === "sendMessage")
      return { ok: true, json: async () => ({ ok: true, result: { message_id: nextId++ } }) };
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 555 } }) };
  };
  const env = { BOT_TOKEN: "T", ADMIN_IDS: "42",
    UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" };
  const msg = (text) => ({ message: { message_id: 1, chat: { id: 7, type: "private" },
    from: { id: 42 }, text } });
  const cb = (data, mid = 555) => ({ callback_query: { id: "q", data,
    from: { id: 42 }, message: { message_id: mid, chat: { id: 7, type: "private" } } } });
  return { calls, env, fetchImpl, msg, cb };
}

test("one tab: text commands send fresh tab at bottom + delete old", async () => {
  const { calls, env, fetchImpl, msg } = harness();
  await handleUpdate(msg("/start"), env, fetchImpl);
  await handleUpdate(msg("/help"), env, fetchImpl);
  await handleUpdate(msg("/start"), env, fetchImpl);
  await handleUpdate(msg("/fpwg"), env, fetchImpl);
  const sends = calls.filter((c) => c.method === "sendMessage");
  const edits = calls.filter((c) => c.method === "editMessageText");
  const dels = calls.filter((c) => c.method === "deleteMessage");
  assert.equal(sends.length, 4, JSON.stringify(calls.map(c=>c.method)));
  assert.equal(edits.length, 0); // never invisible edit of old tab
  assert.equal(dels.length, 3); // old tab removed each time: one tab
  assert.deepEqual(dels.map((d) => d.body.message_id), [555, 556, 557]);
});

test("one tab: stale/deleted tab edit failure falls back to new tab", async () => {
  const { calls, env, fetchImpl, msg, cb } = harness({ editFails: true });
  await handleUpdate(msg("/start"), env, fetchImpl); // tab 555
  await handleUpdate(cb("more", 555), env, fetchImpl); // edit fails -> send
  const sends = calls.filter((c) => c.method === "sendMessage");
  assert.equal(sends.length, 2);
  assert.match(sends[1].body.text, /All controls are in the app/);
  assert.deepEqual(sends[1].body.reply_markup.inline_keyboard.flat()
    .map((b) => b.text), [">_ Open MySub App"]);
  const del = calls.find((c) => c.method === "deleteMessage");
  assert.equal(del.body.message_id, 555); // stale tab cleaned, id updated
});

test("one tab: stale callbacks edit tapped message to Open App, no new sends", async () => {
  const { calls, env, fetchImpl, msg, cb } = harness();
  await handleUpdate(msg("/start"), env, fetchImpl);
  await handleUpdate(cb("more"), env, fetchImpl);
  await handleUpdate(cb("help"), env, fetchImpl);
  await handleUpdate(cb("menu"), env, fetchImpl);
  await handleUpdate(cb("adm:home"), env, fetchImpl);
  // stale copy-block button (message 999): morphs that message, sends nothing
  await handleUpdate(cb("tab:555", 999), env, fetchImpl);
  const sends = calls.filter((c) => c.method === "sendMessage");
  assert.equal(sends.length, 1);
  const edits = calls.filter((c) => c.method === "editMessageText");
  assert.deepEqual(edits.map((c) => c.body.message_id),
    [555, 555, 555, 555, 999]);
  for (const e of edits) {
    assert.match(e.body.text, /All controls are in the app/);
    assert.deepEqual(e.body.reply_markup.inline_keyboard.flat()
      .map((b) => b.text), [">_ Open MySub App"]);
  }
  const answers = calls.filter((c) => c.method === "answerCallbackQuery");
  assert.equal(answers.length, 5);
  assert.ok(answers.every((c) => c.body.text === ""));
});

test("one tab: every flow leaves exactly 1 live bot message", async () => {
  for (let round = 0; round < 3; round++) {
    const { calls, env, fetchImpl, msg, cb } = harness();
    const live = new Set(); let seen = 0;
    const step = async (update) => {
      await handleUpdate(update, env, fetchImpl);
      for (; seen < calls.length; seen++) {
        const c = calls[seen];
        if (c.method === "sendMessage") live.add(555 + [...live].length + seen); // ids sequential from 555 in harness order
        if (c.method === "deleteMessage") live.delete(c.body.message_id);
      }
      // recount precisely from call order
      live.clear(); let nid = 555;
      for (const c of calls) {
        if (c.method === "sendMessage") live.add(nid++);
        if (c.method === "deleteMessage") live.delete(c.body.message_id);
      }
      assert.equal(live.size, 1, JSON.stringify(calls.map(c=>c.method)));
    };
    await step(msg("/start")); await step(cb("more")); await step(cb("sub"));
    await step(cb("country")); await step(cb("cc:SG")); await step(msg("/help"));
    await step(msg("/sub")); await step(msg("/country JP")); await step(msg("/fpwg"));
    await step(cb("menu")); await step(msg("/start"));
  }
});
