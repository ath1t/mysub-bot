import { test } from "node:test";
import assert from "node:assert/strict";
import { mainMenu, moreMenu, stripButtonStyles, handleUpdate } from "../lib/bot.js";

const flat = (m) => m.inline_keyboard.flat();
const byData = (m, d) => flat(m).find((b) => b.callback_data === d);

test("semantic colors: primary generate, navigation unstyled", () => {
  const home = mainMenu();
  assert.equal(byData(home, "cfwg").style, "primary");
  assert.equal(byData(home, "mywg").style, "primary");
  for (const d of ["adm:list", "adm:home", "more"])
    assert.equal(byData(home, d).style, undefined, d);
  assert.ok(flat(moreMenu()).every((b) => b.style === undefined));
  // only the three Bot API styles, ever
  for (const b of flat(home))
    assert.ok([undefined, "primary", "success", "danger"].includes(b.style));
});

test("stripButtonStyles removes style, keeps buttons intact", () => {
  const stripped = stripButtonStyles(mainMenu());
  assert.ok(flat(stripped).every((b) => !("style" in b)));
  assert.equal(byData(stripped, "cfwg").text, "🔑 Generate CFWG");
  assert.equal(stripButtonStyles(undefined), undefined);
});

test("API rejects style -> retry once without styles", async () => {
  const bodies = [];
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes("api.telegram.org")) {
      bodies.push(JSON.parse(opts.body));
      const styled = JSON.stringify(bodies.at(-1)).includes('"style"');
      return { ok: !styled, json: async () => styled
        ? { ok: false, description: "Bad Request: button style unsupported" }
        : { ok: true } };
    }
    return { ok: true, json: async () => [] }; // redis sweep etc.
  };
  const env = { ADMIN_IDS: "111", BOT_TOKEN: "t" };
  const handled = await handleUpdate(
    { message: { chat: { id: 1, type: "private" }, from: { id: 111 },
      text: "/start" } }, env, fetchImpl);
  assert.equal(handled, true);
  assert.equal(bodies.length, 2);
  assert.ok(JSON.stringify(bodies[0]).includes('"style":"primary"'));
  assert.ok(!JSON.stringify(bodies[1]).includes('"style"'));
  assert.equal(bodies[1].text, bodies[0].text);
});
