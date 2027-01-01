import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHmac } from "node:crypto";
import { route, handleUpdate, secretMatches, linksFor, mainMenu, MINI_APP_URL, FALLBACK_APP_URL,
  subscriptionMessage, countryMessage, countryMenu, helpMessage, statsMessage } from "../lib/bot.js";
import { handleApp } from "../lib/app.js";

const appEnv = { BOT_TOKEN: "123:test", ADMIN_IDS: "42" };
function initData(id) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "T" }) });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(appEnv.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}
const onlyOpenApp = (m) => {
  assert.match(m.text, /All controls are in the app/);
  assert.deepEqual(m.reply_markup.inline_keyboard.flat().map((b) => b.text),
    [">_ Open MySub App"]);
};
import handler from "../api/webhook.js";

test("links are raw + jsDelivr mirror", () => {
  assert.deepEqual(linksFor("country/SG.txt"), {
    main: "https://raw.githubusercontent.com/ath1t/mysub/main/country/SG.txt",
    mirror: "https://cdn.jsdelivr.net/gh/ath1t/mysub@main/country/SG.txt",
  });
});

test("chat routes Open App only; internal sub/country/help preserved", async () => {
  for (const p of ["/start", "/help", "/sub", "/cfwg", "/country sg",
      "cc:MM", "/country XYZ", "nonsense", "country", "/mywg", "/fpwg"])
    onlyOpenApp(await route(p));
  for (const p of ["/sub", "/country sg", "cc:MM", "country", "/admin", "/keys"]) {
    const m = await route(p, fetch, false);
    assert.equal(m.text, "Only admin has access", p);
    assert.deepEqual(m.reply_markup.inline_keyboard.flat().map((b) => b.text),
      [">_ Open MySub App", "Buy More"], p);
  }
  assert.match(helpMessage().text, /\/country SG/);
  const sub = subscriptionMessage();
  for (const p of ["sub/base64.txt", "top100.txt", "clash.yaml", "singbox.json"])
    assert.ok(sub.text.includes(p), p);
  assert.ok(countryMessage("sg").text.includes("country/SG.txt"));
  assert.ok(countryMessage("MM").text.includes("country/MM.txt"));
  assert.match(countryMessage("XYZ").text, /2-letter/);
  const datas = countryMenu().reply_markup.inline_keyboard.flat()
    .map((b) => b.callback_data);
  assert.ok(datas.includes("cc:SG") && datas.includes("menu"));
});

test("app subscriptions (admin): stats, links, countries; non-admin denied", async () => {
  const ok = async () => ({ ok: true, json: async () => ({ count: 1845, top: 100 }) });
  const r = await handleApp(appEnv,
    { action: "subscriptions", initData: initData(42) }, ok);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.stats, { count: 1845, top: 100 });
  const joined = JSON.stringify(r.json.links);
  for (const p of ["sub/base64.txt", "top100.txt", "clash.yaml", "singbox.json"])
    assert.ok(joined.includes(p), p);
  assert.ok(r.json.countries.some((c) => c.cc === "SG" &&
    JSON.stringify(c).includes("country/SG.txt")));
  const down = async () => { throw new Error("down"); };
  const r2 = await handleApp(appEnv,
    { action: "subscriptions", initData: initData(42) }, down);
  assert.equal(r2.json.stats, null); // links still served
  assert.equal(r2.json.links.length, 4);
  const denied = await handleApp(appEnv,
    { action: "subscriptions", initData: initData(7) }, ok);
  assert.deepEqual([denied.status, denied.json.error],
    [403, "Only admin has access"]);
});

test("stats internal uses manifest, falls back; chat /stats Open App", async () => {
  const ok = async () => ({ ok: true, json: async () => ({ count: 1845, top: 100 }) });
  assert.match((await statsMessage(ok)).text, /1,845/);
  const down = async () => { throw new Error("down"); };
  assert.match((await statsMessage(down)).text, /Unavailable/);
  onlyOpenApp(await route("/stats", ok));
  assert.equal((await route("/stats", ok, false)).text, "Only admin has access");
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
  onlyOpenApp(calls[0][1]);
  assert.equal(await handleUpdate(
    { callback_query: { id: "q1", data: "sub", from: { id: 42 }, message: { chat: { id: 7 } } } }, env, fake), true);
  assert.ok(calls.some(([u]) => u.endsWith("/answerCallbackQuery")));
  assert.equal(await handleUpdate({ message: { chat: { id: 7 }, from: { id: 42 }, photo: [] } }, env, fake), false);
});

test("mini app web_app button + page", async () => {
  assert.equal(MINI_APP_URL, "https://mysub-bot.vercel.app/app.html");
  assert.equal(FALLBACK_APP_URL, "https://mysub-bot.vercel.app/app.html");
  const flat = mainMenu().inline_keyboard.flat();
  assert.equal(flat.length, 1);
  assert.deepEqual(flat[0].web_app, { url: MINI_APP_URL });
  assert.equal(flat[0].text, ">_ Open MySub App");
  onlyOpenApp(await route("/app"));
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  for (const s of ["telegram-web-app.js", "Telegram.WebApp",
    "HapticFeedback", "/api/app", "Probe + generate",
    "Copy Hiddify link", "navigator.clipboard"])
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
