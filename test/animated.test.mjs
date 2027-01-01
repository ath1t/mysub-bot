import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateKeyPairSync } from "node:crypto";
import { progressBar, generationFrame, generationFailedFrame,
  mainMenu, fpwgOfferMessage, handleUpdate, handleUsque } from "../lib/bot.js";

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

test("stale noop/generate callbacks: chat re-renders Open App only", async () => {
  const calls = [];
  const fake = async (url, opts = {}) => {
    calls.push({ kind: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 5 } }) };
  };
  const env = { BOT_TOKEN: "t", ADMIN_IDS: "42" };
  for (const data of ["noop", "mywg", "fpwg-now", "menu"]) {
    calls.length = 0;
    const msg = { callback_query: { id: "q", data, from: { id: 42 },
      message: { message_id: 5, chat: { id: 7, type: "private" } } } };
    assert.equal(await handleUpdate(msg, env, fake), true, data);
    assert.deepEqual(calls.map((c) => c.kind),
      ["answerCallbackQuery", "editMessageText"], data);
    assert.equal(calls[0].body.text, "", data); // no Generating/Working toast
    assert.match(calls[1].body.text, /All controls are in the app/, data);
    assert.deepEqual(flat(calls[1].body.reply_markup).map((b) => b.text),
      [">_ Open MySub App"], data);
  }
});

test("generation progress callbacks in order, silentChat state link", async () => {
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
  const frames = [], state = {};
  assert.equal(await handleUsque(
    { chatId: 7, chatType: "private", userId: 42 }, env, fake, "combined",
    { silentChat: true, state,
      onProgress: (pct, stage) => frames.push([pct, stage]) }), true);
  const pcts = frames.map(([pct]) => pct);
  assert.deepEqual(pcts, [20, 45, 70, 90]);
  assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b), "monotonic");
  assert.ok(frames.every(([, stage]) => typeof stage === "string" && stage));
  // progressBar/frame rendering of those milestones (app progress UI)
  assert.equal(progressBar(pcts[0]), "██░░░░░░░░ 20%");
  assert.match(flat(generationFrame("MYWG + FPWG", 20, frames[0][1])
    .reply_markup)[0].text, /⏳ Generating MYWG \+ FPWG… 20%/);
  assert.equal(flat(generationFrame("MYWG + FPWG", 100, "done")
    .reply_markup)[0].style, "success");
  assert.equal(state.subName, "MYWG+FPWG");
  assert.match(state.subUrl, /mysub-bot\.vercel\.app\/s\/[A-Za-z0-9_-]{40,}/);
  assert.equal(state.deliveredInTab, true);
  assert.equal(calls.length, 0, "silentChat: no chat messages/edits/documents");
});

test("probe page: animated button states + progress fill + haptics", async () => {
  const html = await readFile(new URL("../public/probe.html", import.meta.url), "utf8");
  for (const s of ["@keyframes pulse", "button.running", "button:active",
    "prefers-reduced-motion", 'id="fill"', "transition:width",
    "⏳ Probing edges…", "✅ Done", "🔄 Retry probe", "HapticFeedback"])
    assert.ok(html.includes(s), s);
});
