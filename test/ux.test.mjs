import { test } from "node:test";
import assert from "node:assert/strict";
import { route, mainMenu, moreMenu, adminMenu, startMessage, helpMessage } from "../lib/bot.js";

const rows = (m) => m.inline_keyboard;
test("home is uncrowded: MASQUE only, 3 primary actions + More, max 2/row", () => {
  const kb = rows(mainMenu());
  assert.ok(kb.every((r) => r.length <= 2));
  assert.deepEqual(kb.flat().map((b) => b.callback_data),
    ["mywg", undefined, "adm:list", "adm:home", "more"]); // FPWG = probe Mini App
  assert.ok(kb.flat().some((b) => b.web_app?.url.endsWith("/probe.html")));
  assert.ok(startMessage().text.length < 120);
});
test("more/help/sub/country hierarchical with back nav, max 2/row", async () => {
  for (const p of ["more", "help", "sub", "country"]) {
    const m = await route(p);
    assert.ok(rows(m.reply_markup).every((r) => r.length <= 2), p);
    assert.ok(rows(m.reply_markup).flat().some((b) => b.callback_data === "menu"), p);
  }
  assert.ok(helpMessage().text.split("\n").length <= 16);
  assert.ok(rows(moreMenu()).flat().some((b) => b.callback_data === "help"));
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
  assert.match(startMessage().text, /MYWG: 1 copy · FPWG: 2 copies/);
});
