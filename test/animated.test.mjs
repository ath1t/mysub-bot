import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateKeyPairSync } from "node:crypto";
import { progressBar, generationFrame, generationFailedFrame,
  mainMenu, fpwgOfferMessage, handleUpdate } from "../lib/bot.js";

const flat = (m) => m.inline_keyboard.flat();

test("progressBar ASCII frames clamp + fill", () => {
  assert.equal(progressBar(0), "░░░░░░░░░░ 0%");
  assert.equal(progressBar(20), "██░░░░░░░░ 20%");
  assert.equal(progressBar(100), "██████████ 100%");
  assert.equal(progressBar(150), "██████████ 100%");
  assert.equal(progressBar(-5), "░░░░░░░░░░ 0%");
});

test("generation frames: loading label/style -> done success / failed danger", () => {
  const load = generationFrame("MYWG", 45, "enrolling…", 2);
  assert.match(load.text, /MYWG/);
  assert.ok(load.text.includes("█████░░░░░ 50%") || load.text.includes("45%"));
  const [state, bar] = flat(load.reply_markup);
  assert.equal(state.text, "⏳ Generating MYWG… 45%");
  assert.equal(state.style, "primary");
  assert.equal(state.callback_data, "noop");
  assert.match(bar.text, /45%$/);

  const done = generationFrame("FPWG", 100, "done");
  assert.match(done.text, /✅.*FPWG.*ready/);
  assert.ok(done.text.includes("██████████ 100%"));
  assert.equal(flat(done.reply_markup)[0].text, "✅ FPWG ready");
  assert.equal(flat(done.reply_markup)[0].style, "success");
  assert.equal(flat(done.reply_markup)[1].callback_data, "fpwg-now");

  const fail = generationFailedFrame("MYWG");
  assert.equal(flat(fail.reply_markup)[0].style, "danger");
  assert.equal(flat(fail.reply_markup)[1].callback_data, "fpwg-now");
});

test("generate buttons colored primary incl. web_app FPWG", () => {
  const home = flat(mainMenu());
  assert.equal(home.find((b) => /Open MySub App/.test(b.text)).style, "primary");
  assert.equal(home.find((b) => b.web_app).style, "primary");
  const offer = flat(fpwgOfferMessage().reply_markup);
  assert.ok(offer.filter((b) => b.style === "primary").length >= 2);
});

test("noop animated-state button: toast only, no edit/send", async () => {
  const calls = [];
  const fake = async (url, opts = {}) => {
    calls.push({ kind: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const env = { BOT_TOKEN: "t", ADMIN_IDS: "42" };
  const msg = { callback_query: { id: "q", data: "noop", from: { id: 42 },
    message: { message_id: 5, chat: { id: 7, type: "private" } } } };
  assert.equal(await handleUpdate(msg, env, fake), true);
  assert.deepEqual(calls.map((c) => c.kind), ["answerCallbackQuery"]);
  assert.match(calls[0].body.text, /Working/);
});

test("generation edits progress frames in order, ends ✅ success button", async () => {
  const pin = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ type: "spki", format: "pem" });
  const calls = [];
  const fake = async (url, opts = {}) => {
    if (url.includes("api.cloudflareclient.com")) {
      if (url.includes("v0a5641")) return { ok: true, json: async () => ({
        id: "wg1", token: "wgtok", config: {
          client_id: Buffer.from([1, 2, 3]).toString("base64"),
          interface: { addresses: { v4: "172.16.0.2/32" } },
          peers: [{ public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=" }] } }) };
      return opts.method === "POST"
        ? { ok: true, json: async () => ({ id: "dev1", token: "tok" }) }
        : { ok: true, json: async () => ({ id: "dev1", config: {
            interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
            peers: [{ public_key: pin,
              endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" } }] } }) };
    }
    calls.push({ kind: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const env = { BOT_TOKEN: "t", ADMIN_IDS: "42" };
  const msg = { callback_query: { id: "q", data: "mywg", from: { id: 42 },
    message: { message_id: 5, chat: { id: 7, type: "private" } } } };
  assert.equal(await handleUpdate(msg, env, fake), true);

  const toast = calls.find((c) => c.kind === "answerCallbackQuery");
  assert.match(toast.body.text, /Generating/);
  const edits = calls.filter((c) => c.kind === "editMessageText");
  assert.ok(edits.length >= 2, `frames: ${edits.length}`);
  assert.ok(edits.length <= 6, "rate-limit safe edit count");
  const pcts = edits.map((e) => Number(e.body.text.match(/(\d+)%/)?.[1]));
  assert.equal(pcts[0], 10);
  assert.equal(pcts.at(-1), 100);
  assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b), "monotonic");
  assert.match(flat(edits[0].body.reply_markup)[0].text, /⏳ Generating MYWG \+ FPWG… 10%/);
  assert.equal(flat(edits[0].body.reply_markup)[0].style, "primary");
  const last = flat(edits.at(-1).body.reply_markup);
  assert.ok(last.some((b) => b.text.includes("My Keys")), "link morphs the one tab");
  const codes = calls.filter((c) => ["sendMessage","editMessageText"].includes(c.kind) &&
    c.body.text?.includes("<pre>"));
  assert.equal(codes.length, 1, "1 link in 1 message/tab");
  assert.equal(codes[0].body.text.split("<pre>").length - 1, 2);
  assert.match(codes[0].body.text, /mysub-bot\.vercel\.app\/s\/[A-Za-z0-9_-]{40,}/);
});

test("probe page: animated button states + progress fill + haptics", async () => {
  const html = await readFile(new URL("../public/probe.html", import.meta.url), "utf8");
  for (const s of ["@keyframes pulse", "button.running", "button:active",
    "prefers-reduced-motion", 'id="fill"', "transition:width",
    "⏳ Probing edges…", "✅ Done", "🔄 Retry probe", "HapticFeedback"])
    assert.ok(html.includes(s), s);
});
