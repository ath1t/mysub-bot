import { test } from "node:test";
import assert from "node:assert/strict";
import { handleUpdate } from "../lib/bot.js";

const env = { BOT_TOKEN: "TEST", ADMIN_IDS: "42" };
const msg = (id, text) => ({ message: { chat: { id: 7, type: "private" }, from: { id }, text } });
const cb = (id, data) => ({ callback_query: { id: "q", data, from: { id }, message: { chat: { id: 7, type: "private" } } } });

function fakeTg(calls) {
  return async (url, opts) => {
    calls.push([url, opts?.body ? JSON.parse(opts.body) : null]);
    return { ok: true, json: async () => ({ ok: true }) };
  };
}

test("non-admin: only \"Only admin has access\" on every route", async () => {
  for (const upd of [msg(99, "/start"), msg(99, "/sub"), msg(99, "/cfwg"),
    msg(99, "/mywg"), msg(99, "/admin"), msg(99, "/myid"), msg(99, "/keys"),
    cb(99, "sub"), cb(99, "cfwg"), cb(99, "adm:list"),
    { message: { chat: { id: 7, type: "private" }, from: { id: 99 },
      web_app_data: { data: "{}" } } }]) {
    const calls = [];
    assert.equal(await handleUpdate(upd, env, fakeTg(calls)), true);
    assert.equal(calls.length, 1, JSON.stringify(upd));
    assert.equal(calls[0][1].text, "Only admin has access");
    assert.equal(calls[0][1].reply_markup, undefined);
    assert.match(calls[0][0], upd.callback_query ? /answerCallbackQuery$/ : /sendMessage$/);
  }
});

test("fail-closed: ADMIN_IDS unset = nobody, only \"Only admin has access\"", async () => {
  const calls = [];
  assert.equal(await handleUpdate(msg(42, "/myid"), { BOT_TOKEN: "T" }, fakeTg(calls)), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].text, "Only admin has access");
});

test("admin: normal routes + /myid still work", async () => {
  const calls = [];
  assert.equal(await handleUpdate(msg(42, "/start"), env, fakeTg(calls)), true);
  assert.equal(await handleUpdate(msg(42, "/myid"), env, fakeTg(calls)), true);
  assert.match(calls.at(-1)[1].text, /42/);
});
