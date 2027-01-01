import { test } from "node:test";
import assert from "node:assert/strict";
import { mainMenu, moreMenu, stripButtonStyles, handleUpdate } from "../lib/bot.js";

const flat = (m) => m.inline_keyboard.flat();
const byData = (m, d) => flat(m).find((b) => b.callback_data === d);

test("semantic colors: Matrix green (success) Open App only, internal navigation unstyled", () => {
  const home = mainMenu();
  assert.equal(flat(home).length, 1);
  assert.equal(flat(home).find((b) => /Open MySub App/.test(b.text)).style, "success");
  for (const d of ["adm:list", "adm:home", "more", "fpwg"])
    assert.equal(byData(home, d), undefined, d); // no chat navigation buttons
  assert.ok(flat(moreMenu()).every((b) => b.style === undefined));
  // only the three Bot API styles, ever
  for (const b of flat(home))
    assert.ok([undefined, "primary", "success", "danger"].includes(b.style));
});

test("stripButtonStyles removes style, keeps buttons intact", () => {
  const stripped = stripButtonStyles(mainMenu());
  assert.ok(flat(stripped).every((b) => !("style" in b)));
  assert.equal(flat(stripped)[0].text, ">_ Open MySub App");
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
  assert.equal(bodies.length, 3); // setChatMenuButton + styled + retry
  assert.ok(JSON.stringify(bodies[1]).includes('"style":"success"'));
  assert.ok(!JSON.stringify(bodies[2]).includes('"style"'));
  assert.equal(bodies[2].text, bodies[1].text);
  assert.equal(bodies[0].menu_button.text, ">_ Open");
  assert.equal(bodies[0].menu_button.type, "web_app");
});
