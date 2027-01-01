import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Regression: a double-else syntax error in app.html init killed the whole
// inline script, so every Mini App button was dead while tests stayed green.
test("inline scripts parse (app + probe)", async () => {
  for (const f of ["app.html", "probe.html"]) {
    const html = await readFile(new URL(`../public/${f}`, import.meta.url), "utf8");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length, f);
    for (const [, code] of scripts) assert.doesNotThrow(() => new Function(code), f);
  }
});

test("every static button has a handler", async () => {
  const html = await readFile(new URL("../public/app.html", import.meta.url), "utf8");
  const ids = [...html.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 4, ids.join(","));
  for (const id of ids.filter((i) => !i.endsWith("Tab"))) // nav tabs wired below
    assert.ok(html.includes(`$("${id}").onclick`), `no onclick for #${id}`);
  // nav + owner segmented controls wired via querySelectorAll
  assert.match(html, /querySelectorAll\("nav button"\)\.forEach\(b=>b\.onclick/);
  assert.match(html, /querySelectorAll\("\[data-owner\]"\)\.forEach\(b=>b\.onclick/);
  // dynamic buttons (keys/requests/settings/subs) assign onclick at creation
  assert.ok((html.match(/\.onclick=/g) || []).length >= 10);
  // Telegram-safe confirm (window.confirm is unreliable in WebApp)
  assert.match(html, /tg\.showConfirm/);
  assert.doesNotMatch(html, /[^A-Za-z]confirm\(label/);
});
