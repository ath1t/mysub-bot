import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { route, handleUpdate, secretMatches, linksFor, mainMenu, moreMenu, MINI_APP_URL, FALLBACK_APP_URL } from "../lib/bot.js";
import handler from "../api/webhook.js";

test("links are raw + jsDelivr mirror", () => {
  assert.deepEqual(linksFor("country/SG.txt"), {
    main: "https://raw.githubusercontent.com/ath1t/mysub/main/country/SG.txt",
    mirror: "https://cdn.jsdelivr.net/gh/ath1t/mysub@main/country/SG.txt",
  });
});

test("start/help/sub/country routes", async () => {
  assert.match((await route("/start")).text, /MASQUE \+ Freeport keys/);
  assert.match((await route("/help")).text, /\/country SG/);
  const sub = await route("/sub");
  for (const p of ["sub/base64.txt", "top100.txt", "clash.yaml", "singbox.json"])
    assert.ok(sub.text.includes(p), p);
  assert.match((await route("/cfwg")).text, /MYWG \+ FPWG.*1 subscription link/);
  assert.ok((await route("/country sg")).text.includes("country/SG.txt"));
  assert.ok((await route("cc:MM")).text.includes("country/MM.txt"));
  assert.match((await route("/country XYZ")).text, /2-letter/);
  assert.match((await route("nonsense")).text, /Pick an option/);
  const menu = await route("country");
  const datas = menu.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(datas.includes("cc:SG") && datas.includes("menu"));
});

test("stats uses manifest, falls back gracefully", async () => {
  const ok = async () => ({ ok: true, json: async () => ({ count: 1845, top: 100 }) });
  assert.match((await route("/stats", ok)).text, /1,845/);
  const down = async () => { throw new Error("down"); };
  assert.match((await route("/stats", down)).text, /Unavailable/);
});

test("handleUpdate replies + answers callback, ignores non-text", async () => {
  const calls = [];
  const fake = async (url, opts) => {
    calls.push([url, JSON.parse(opts.body)]);
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const env = { BOT_TOKEN: "TEST", ADMIN_IDS: "42,43" };
  assert.equal(await handleUpdate({ message: { chat: { id: 7 }, from: { id: 42 }, text: "/sub" } }, env, fake), true);
  assert.equal(calls[0][1].chat_id, 7);
  assert.equal(await handleUpdate(
    { callback_query: { id: "q1", data: "sub", from: { id: 42 }, message: { chat: { id: 7 } } } }, env, fake), true);
  assert.ok(calls.some(([u]) => u.endsWith("/answerCallbackQuery")));
  assert.equal(await handleUpdate({ message: { chat: { id: 7 }, from: { id: 42 }, photo: [] } }, env, fake), false);
});

test("mini app web_app button + page", async () => {
  assert.equal(MINI_APP_URL, "https://ath1t.is-a.dev/mysub/");
  assert.equal(FALLBACK_APP_URL, "https://mysub-bot.vercel.app/app.html");
  const flat = moreMenu().inline_keyboard.flat();
  const app = flat.find((b) => b.web_app);
  assert.deepEqual(app.web_app, { url: MINI_APP_URL });
  assert.match(app.text, /Mini App/);
  assert.match((await route("/app")).text, /MASQUE \+ Freeport keys/);
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  for (const s of ["telegram-web-app.js", "Telegram.WebApp", "themeChanged",
    "HapticFeedback", "sub/manifest.json", "sub/base64.txt",
    "country/", "navigator.clipboard"])
    assert.ok(html.includes(s), s);
});

test("webhook fails closed + secret check", async () => {
  assert.equal(secretMatches("abc", "abc"), true);
  assert.equal(secretMatches("abd", "abc"), false);
  assert.equal(secretMatches(null, "abc"), false);
  const call = async (headers, body = "{}") => {
    let status; const res = { status(c){status=c;return this;}, json(){return this;}, send(){return this;} };
    await handler({ method: "POST", headers, body }, res); return status;
  };
  delete process.env.BOT_TOKEN; delete process.env.WEBHOOK_SECRET;
  assert.equal(await call({}), 503);
  process.env.BOT_TOKEN = "t"; process.env.WEBHOOK_SECRET = "s";
  assert.equal(await call({ "x-telegram-bot-api-secret-token": "wrong" }), 401);
  assert.equal(await call({ "x-telegram-bot-api-secret-token": "s" }, "not json"), 400);
  let status; const res = { status(c){status=c;return this;}, json(){return this;}, send(){return this;} };
  await handler({ method: "GET", headers: {} }, res); assert.equal(status, 200);
});
