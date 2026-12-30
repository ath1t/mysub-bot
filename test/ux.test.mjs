import { test } from "node:test";
import assert from "node:assert/strict";
import { route, mainMenu, moreMenu, adminMenu, startMessage, helpMessage } from "../lib/bot.js";

const rows = (m) => m.inline_keyboard;
test("home is uncrowded: 4 primary actions + More, max 2/row", () => {
  const kb = rows(mainMenu());
  assert.ok(kb.every((r) => r.length <= 2));
  assert.deepEqual(kb.flat().map((b) => b.callback_data),
    ["cfwg", "mywg", "adm:list", "adm:home", "more"]);
  assert.ok(startMessage().text.length < 120);
});
test("more/help/sub/country hierarchical with back nav, max 2/row", async () => {
  for (const p of ["more", "help", "sub", "country", "warp"]) {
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
