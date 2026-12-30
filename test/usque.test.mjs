import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { _resetCooldowns } from "../lib/wgcf.js";
import { handleUpdate, route, mainMenu } from "../lib/bot.js";

const WG_REG = { id: "wg-device", token: "wg-token", config: {
  interface: { addresses: { v4: "172.16.0.2", v6: "2606:4700:110:8f85::2" } },
  peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=",
    endpoint: { host: "engage.cloudflareclient.com:2408" } }],
} };

function fakeAll({ failWarp = false } = {}) {
  const calls = [];
  const fake = async (url, opts = {}) => {
    if (url.includes("api.cloudflareclient.com")) {
      calls.push({ kind: "cloudflare", url, method: opts.method });
      if (failWarp) return { ok: false, status: 429, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => WG_REG };
    }
    if (url.endsWith("/sendDocument")) {
      calls.push({ kind: "document", filename: opts.body.get("document").name,
        caption: opts.body.get("caption"), content: await opts.body.get("document").text() });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    calls.push({ kind: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  return { calls, fake };
}
const env = { BOT_TOKEN: "test-token" };

beforeEach(() => _resetCooldowns());

test("/mywg private: sends exactly one .conf document, no json; group refused; shared cooldown", async () => {
  const { calls, fake } = fakeAll();
  const priv = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/mywg" } };
  assert.equal(await handleUpdate(priv, env, fake), true);
  const docs = calls.filter((c) => c.kind === "document");
  assert.deepEqual(docs.map((d) => d.filename), ["mysub-mywg.conf"]);
  assert.match(docs[0].caption, /MYWG/);
  assert.match(docs[0].caption, /WireGuard/);
  assert.match(docs[0].caption, /PRIVATE KEY/);
  assert.match(docs[0].content, /\[Interface\]/);
  assert.match(docs[0].content, /Endpoint = engage\.cloudflareclient\.com:2408/);
  const cf = calls.filter((c) => c.kind === "cloudflare");
  assert.ok(cf.length >= 1);
  assert.ok(cf.every((c) => !c.url.includes("v0a4471")));
  const wgcfMsg = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/cfwg" } };
  await handleUpdate(wgcfMsg, env, fake);
  assert.match(calls.at(-1).body.text, /wait \d+s/);
  _resetCooldowns();
  const before = calls.filter((c) => c.kind === "cloudflare").length;
  const group = { message: { chat: { id: -100, type: "supergroup" }, from: { id: 43 }, text: "/mywg" } };
  assert.equal(await handleUpdate(group, env, fake), true);
  assert.equal(calls.filter((c) => c.kind === "cloudflare").length, before);
  assert.match(calls.at(-1).body.text, /private chat/);
});

test("/mywg failure: no documents, clear retry note, cooldown once", async () => {
  const { calls, fake } = fakeAll({ failWarp: true });
  const priv = { message: { chat: { id: 7, type: "private" }, from: { id: 42 }, text: "/mywg" } };
  assert.equal(await handleUpdate(priv, env, fake), true);
  assert.equal(calls.filter((c) => c.kind === "document").length, 0);
  assert.match(calls.at(-1).body.text, /generation failed/);
  const cf = calls.filter((c) => c.kind === "cloudflare").length;
  await handleUpdate(priv, env, fake);
  assert.match(calls.at(-1).body.text, /wait \d+s/);
  assert.equal(calls.filter((c) => c.kind === "cloudflare").length, cf);
});

test("help + menu mention MYWG conf only, aliases kept", async () => {
  const help = (await route("/help")).text;
  assert.match(help, /\/mywg — MYWG/);
  assert.ok(!help.includes("config.json"));
  const buttons = mainMenu().inline_keyboard.flat();
  assert.ok(buttons.some((b) => b.callback_data === "mywg" && /MYWG/.test(b.text)));
  assert.ok(!buttons.some((b) => /MASQUE|usque/i.test(b.text)));
  assert.match((await route("/mywg")).text, /private chat/);
  assert.match((await route("/usque")).text, /private chat/); // alias
  assert.match((await route("/masque")).text, /private chat/); // alias
});
