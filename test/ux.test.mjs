import { test } from "node:test";
import assert from "node:assert/strict";
import { route, mainMenu, moreMenu, adminMenu, startMessage, helpMessage } from "../lib/bot.js";

const rows = (m) => m.inline_keyboard;
test("home is Open App only, max 2/row", () => {
  const kb = rows(mainMenu());
  assert.ok(kb.every((r) => r.length <= 2));
  assert.deepEqual(kb.flat().map((b) => b.callback_data), [undefined]);
  assert.deepEqual(kb.flat().map((b) => b.text), [">_ Open MySub App"]);
  assert.ok(kb.flat().some((b) => b.web_app?.url.endsWith("/app.html")));
  assert.deepEqual(mainMenu(false).inline_keyboard.flat().map(b=>b.text), [">_ Open MySub App"]);
  assert.ok(startMessage().text.length < 220);
});
test("chat routes are Open App only; internal menus keep back nav", async () => {
  for (const p of ["more", "help", "sub", "country", "/start", "/mywg", "menu"]) {
    const m = await route(p);
    assert.match(m.text, /All controls are in the app/, p);
    assert.deepEqual(rows(m.reply_markup).flat().map((b) => b.text),
      [">_ Open MySub App"], p);
  }
  for (const p of ["more", "sub", "country", "adm:home", "/admin", "/keys"]) {
    const m = await route(p, fetch, false);
    assert.equal(m.text, "Only admin has access", p);
    assert.deepEqual(rows(m.reply_markup).flat().map((b) => b.text),
      [">_ Open MySub App"], p);
  }
  // Internal (app-era) menu builders still hierarchical, max 2/row.
  assert.ok(rows(moreMenu()).every((r) => r.length <= 2));
  assert.ok(rows(moreMenu()).flat().some((b) => b.callback_data === "help"));
  assert.ok(rows(moreMenu()).flat().some((b) => b.callback_data === "menu"));
  assert.ok(helpMessage().text.split("\n").length <= 16);
});
test("admin menu grouped, max 2/row", () => {
  const kb = rows(adminMenu());
  assert.ok(kb.every((r) => r.length <= 2));
  assert.deepEqual(kb.flat().map((b) => b.callback_data),
    ["adm:list", "adm:stats", "adm:settings", "menu"]);
});

test("help is a 3-step flow; home states copy counts", () => {
  assert.match(helpMessage().text, /1 · Generate/);
  assert.match(helpMessage().text, /2 · Import/);
  assert.match(startMessage().text, /MYWG \+ FPWG: 1 link, 1 tab/);
});
