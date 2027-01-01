import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { handleApp } from "../lib/app.js";
import { mainMenu, MINI_APP_URL } from "../lib/bot.js";

const env = { BOT_TOKEN: "123:test", ADMIN_IDS: "42" };
function initData(id) {
  const p = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "T" }),
  });
  const check = [...p.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
  p.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return p.toString();
}
const noFetch = async () => { throw new Error("offline"); };

test("mini app: signed initData required, roles separated", async () => {
  assert.equal((await handleApp(env, { action: "me" }, noFetch)).status, 401);
  assert.equal((await handleApp(env, { action: "me", initData: "x" }, noFetch)).status, 401);
  const user = await handleApp(env, { action: "me", initData: initData(7) }, noFetch);
  assert.deepEqual([user.json.admin, user.json.limit], [false, "1 key / month"]);
  const adm = await handleApp(env, { action: "me", initData: initData(42) }, noFetch);
  assert.deepEqual([adm.json.admin, adm.json.limit], [true, "unlimited"]);
  // non-admin admin routes: warning only
  for (const action of ["admin-stats", "admin-action"]) {
    const r = await handleApp(env, { action, initData: initData(7), id: "abcd1234", op: "delete" }, noFetch);
    assert.equal(r.status, 403); assert.equal(r.json.error, "Only admin has access");
  }
});

test("mini app: page + chat fallback buttons both roles", async () => {
  assert.equal(MINI_APP_URL, "https://mysub-bot.vercel.app/app.html");
  for (const admin of [true, false]) {
    const flat = mainMenu(admin).inline_keyboard.flat();
    assert.ok(flat.some((b) => b.web_app?.url === MINI_APP_URL));
    assert.ok(flat.some((b) => /Generate MYWG/.test(b.text))); // chat fallback
    assert.ok(flat.some((b) => /My Keys/.test(b.text)));
    assert.equal(flat.some((b) => /Subscriptions/.test(b.text)), false);
  }
  assert.ok(mainMenu(true).inline_keyboard.flat().some((b) => /Admin/.test(b.text)));
  assert.equal(mainMenu(false).inline_keyboard.flat().some((b) => /Admin/.test(b.text)), false);
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  for (const s of ["telegram-web-app.js", "/api/app", "Probe + generate",
    "Copy Hiddify link", "Copy Shadowrocket link", "My Keys", "Admin Keys",
    "Non-admin Keys", "initData"])
    assert.ok(html.includes(s), s);
});
