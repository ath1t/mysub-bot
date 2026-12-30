// MySub Telegram bot — subscription links published by ath1t/mysub, plus
// /cfwg: fresh WireGuard .conf. /mywg: MASQUE json + WireGuard .conf + Hiddify MASQUE json.
// It never proxies traffic.

import { generateWarpProfile, checkCooldown } from "./wgcf.js";
import { generateUsqueConfig, buildHiddifyMasqueConfig } from "./usque.js";

export const RAW_BASE = "https://raw.githubusercontent.com/ath1t/mysub/main";
export const MIRROR_BASE = "https://cdn.jsdelivr.net/gh/ath1t/mysub@main";
export const SITE_URL = "https://ath1t.is-a.dev/mysub/";
// Mini App opens the main MySub site; public/app.html stays as fallback page.
export const MINI_APP_URL = SITE_URL;
export const FALLBACK_APP_URL = "https://mysub-bot.vercel.app/app.html";

export const POPULAR_COUNTRIES = [
  ["SG", "🇸🇬 Singapore"], ["MM", "🇲🇲 Myanmar"], ["TH", "🇹🇭 Thailand"],
  ["JP", "🇯🇵 Japan"], ["HK", "🇭🇰 Hong Kong"], ["TW", "🇹🇼 Taiwan"],
  ["KR", "🇰🇷 Korea"], ["US", "🇺🇸 USA"], ["GB", "🇬🇧 UK"],
  ["DE", "🇩🇪 Germany"], ["NL", "🇳🇱 Netherlands"], ["FR", "🇫🇷 France"],
];

export function linksFor(path) {
  return { main: `${RAW_BASE}/${path}`, mirror: `${MIRROR_BASE}/${path}` };
}

export function flag(cc) {
  return [...cc.toUpperCase()].map((c) => String.fromCodePoint(0x1f1a5 + c.charCodeAt(0))).join("");
}

const btn = (text, callback_data) => ({ text, callback_data });
const urlBtn = (text, url) => ({ text, url });
const webAppBtn = (text, url) => ({ text, web_app: { url } });

export function mainMenu() {
  return {
    inline_keyboard: [
      [webAppBtn("🚀 Open Mini App", MINI_APP_URL)],
      [btn("🔗 Get subscription", "sub"), btn("🌍 Country", "country")],
      [btn("🌀 CFWG links", "warp"), btn("🔑 CFWG", "cfwg")],
      [btn("🚀 MYWG", "mywg"), btn("📊 Stats", "stats")],
      [urlBtn("🌐 Website", SITE_URL), btn("❓ Help", "help")],
    ],
  };
}

function linkMessage(title, path, note = "") {
  const { main, mirror } = linksFor(path);
  return {
    text:
      `<b>${title}</b>\n\nMain (tap to copy):\n<code>${main}</code>\n\n` +
      `Mirror (jsDelivr):\n<code>${mirror}</code>` +
      (note ? `\n\n${note}` : ""),
    reply_markup: {
      inline_keyboard: [
        [urlBtn("Open main", main), urlBtn("Open mirror", mirror)],
        [btn("🏠 Menu", "menu")],
      ],
    },
  };
}

export function subscriptionMessage() {
  const base = linksFor("sub/base64.txt");
  const top = linksFor("top100.txt");
  const clash = linksFor("clash.yaml");
  const singbox = linksFor("singbox.json");
  return {
    text:
      "<b>🔗 MySub subscriptions</b>\n\n" +
      `All nodes (Base64):\n<code>${base.main}</code>\nMirror:\n<code>${base.mirror}</code>\n\n` +
      `Top 100 (lowest latency):\n<code>${top.main}</code>\n\n` +
      `Clash:\n<code>${clash.main}</code>\n\n` +
      `sing-box:\n<code>${singbox.main}</code>\n\n` +
      "Paste a link into Hiddify / sing-box / Clash as a subscription URL. " +
      "If raw.githubusercontent.com is blocked on your network, use the mirror.",
    reply_markup: { inline_keyboard: [[btn("🌍 By country", "country"), btn("🏠 Menu", "menu")]] },
  };
}

export function countryMenu() {
  const rows = [];
  for (let i = 0; i < POPULAR_COUNTRIES.length; i += 3) {
    rows.push(POPULAR_COUNTRIES.slice(i, i + 3).map(([cc, label]) => btn(label, `cc:${cc}`)));
  }
  rows.push([btn("🏠 Menu", "menu")]);
  return {
    text:
      "<b>🌍 Country subscriptions</b>\n\nPick a country, or send <code>/country SG</code> " +
      "with any 2-letter code. Country is the GeoIP country of the node's ingress IP, " +
      "not a guaranteed exit location.",
    reply_markup: { inline_keyboard: rows },
  };
}

export function countryMessage(ccRaw) {
  const cc = String(ccRaw || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) {
    return {
      text: "Send a 2-letter country code, e.g. <code>/country SG</code>.",
      reply_markup: { inline_keyboard: [[btn("🌍 Country list", "country"), btn("🏠 Menu", "menu")]] },
    };
  }
  return linkMessage(`${flag(cc)} ${cc} subscription`, `country/${cc}.txt`,
    "If this file is empty/missing, that country has no nodes in the current publish — try another or use Top 100.");
}

export function warpMessage() {
  return linkMessage("🌀 CFWG subscription", "warp.txt",
    "Hiddify-specific CFWG (Cloudflare WARP) config. Import it in Hiddify as a subscription.");
}

export function helpMessage() {
  return {
    text:
      "<b>❓ MySub bot</b>\n\n" +
      "Free proxy subscription links, refreshed automatically.\n\n" +
      "/app — open the Mini App\n" +
      "/sub — all subscription links\n" +
      "/country SG — one country (any 2-letter code)\n" +
      "/warp — CFWG subscription links for Hiddify\n" +
      "/cfwg — CFWG: Cloudflare WARP WireGuard .conf (private chat only)\n" +
      "/mywg — MYWG: MASQUE .json (usque-app) + WireGuard .conf + Hiddify MASQUE .json (private chat only)\n" +
      "/stats — current node counts\n" +
      "/help — this message\n\n" +
      `Website: ${SITE_URL}\n` +
      "This bot only shares links; it does not proxy your traffic.",
    reply_markup: mainMenu(),
  };
}

export function startMessage() {
  return {
    text:
      "<b>👋 Welcome to MySub</b>\n\n" +
      "Tap below to get free subscription links for Hiddify, sing-box, or Clash — " +
      "all nodes, by country, CFWG links, or generate your own CFWG .conf / MYWG MASQUE + .conf + Hiddify.",
    reply_markup: mainMenu(),
  };
}

export async function statsMessage(fetchImpl = fetch) {
  let manifest = null;
  for (const base of [RAW_BASE, MIRROR_BASE]) {
    try {
      const res = await fetchImpl(`${base}/sub/manifest.json`, { signal: AbortSignal.timeout(8000) });
      if (res.ok) { manifest = await res.json(); break; }
    } catch { /* try mirror */ }
  }
  if (!manifest || typeof manifest.count !== "number") {
    return {
      text: "📊 Stats are unavailable right now — the subscription links still work.",
      reply_markup: mainMenu(),
    };
  }
  return {
    text:
      "<b>📊 MySub stats</b>\n\n" +
      `Total nodes: <b>${manifest.count.toLocaleString("en-US")}</b>\n` +
      `Top-latency set: <b>${manifest.top ?? "—"}</b>\n\n` +
      "Lists refresh automatically every few hours.",
    reply_markup: { inline_keyboard: [[btn("🔗 Get subscription", "sub"), btn("🏠 Menu", "menu")]] },
  };
}

/** Route a command/callback payload to a reply. Pure except stats fetch. */
export async function route(payload, fetchImpl = fetch) {
  const [cmd, arg] = String(payload || "").trim().split(/\s+/, 2);
  const c = cmd.toLowerCase().replace(/@\w+$/, "");
  if (c === "/start" || c === "menu" || c === "/app") return startMessage();
  if (c === "/help" || c === "help") return helpMessage();
  if (c === "/sub" || c === "/subscription" || c === "sub") return subscriptionMessage();
  if (c === "/country" || c === "country") return arg ? countryMessage(arg) : countryMenu();
  if (c.startsWith("cc:")) return countryMessage(c.slice(3));
  if (c === "/warp" || c === "warp") return warpMessage();
  if (c === "/cfwg" || c === "/wgcf" || c === "cfwg" || c === "wgcf") return {
    text: "🔑 Send /cfwg in a private chat with me and I'll generate your CFWG (Cloudflare WARP WireGuard) .conf.",
    reply_markup: mainMenu(),
  };
  if (c === "/mywg" || c === "/usque" || c === "/masque" || c === "mywg" || c === "usque") return {
    text: "🚀 Send /mywg in a private chat with me and I'll generate your MYWG MASQUE .json + WireGuard .conf + Hiddify MASQUE .json.",
    reply_markup: mainMenu(),
  };
  if (c === "/stats" || c === "stats") return statsMessage(fetchImpl);
  return {
    text: "I didn't get that — pick an option below 👇",
    reply_markup: mainMenu(),
  };
}

async function tg(env, method, body, fetchImpl) {
  const res = await fetchImpl(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return res.json().catch(() => ({ ok: false }));
}

async function tgDocument(env, chatId, filename, content, caption, fetchImpl, mime = "text/plain") {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("document", new Blob([content], { type: mime }), filename);
  form.append("caption", caption);
  form.append("reply_markup", JSON.stringify({
    inline_keyboard: [[btn("🏠 Menu", "menu")]],
  }));
  const res = await fetchImpl(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, {
    method: "POST",
    body: form, // undici sets the multipart boundary; do not set content-type
    signal: AbortSignal.timeout(10000),
  });
  return res.json().catch(() => ({ ok: false }));
}

async function sendText(env, chatId, text, fetchImpl) {
  const sent = await tg(env, "sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML",
    disable_web_page_preview: true, reply_markup: mainMenu(),
  }, fetchImpl);
  return sent?.ok === true;
}

/**
 * /cfwg + /mywg — fresh account + WireGuard .conf, private chat only.
 * The conf (with its private key) goes only to the requesting chat as a
 * document; it is never logged or stored. No retry on ambiguous failure:
 * re-running mints a fresh account instead of risking duplicates.
 */
async function handleWarpConf({ chatId, chatType, userId, isBot }, env, fetchImpl, brand) {
  const { name, filename, emoji, command, blurb } = brand;
  if (isBot) return false;
  if (chatType !== "private") {
    return sendText(env, chatId,
      emoji + " For your security, " + name + " configs are only generated in a private chat — " +
      "the file contains a private key. DM me " + command + " directly.", fetchImpl);
  }
  const wait = checkCooldown(userId);
  if (wait > 0) {
    return sendText(env, chatId,
      `⏳ Please wait ${wait}s before generating another ${name} config.`, fetchImpl);
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "upload_document" }, fetchImpl)
    .catch(() => null);
  let profile;
  try {
    profile = await generateWarpProfile(fetchImpl);
  } catch {
    return sendText(env, chatId,
      "⚠️ " + name + " generation failed right now (Cloudflare may be rate-limiting). " +
      "Please try " + command + " again in a few minutes.", fetchImpl);
  }
  const sent = await tgDocument(env, chatId, filename, profile,
    emoji + " Your " + name + " config — " + blurb + ".\n" +
    "Import it into WireGuard / Hiddify / sing-box.\n" +
    "⚠️ It contains a PRIVATE KEY — don't share or forward it. " +
    "Delete this message after importing. Lost it? Run " + command + " for a fresh one.",
    fetchImpl).catch(() => ({ ok: false }));
  if (sent?.ok !== true) {
    return sendText(env, chatId,
      "⚠️ Couldn't send the config file. Please run " + command + " again for a fresh one.", fetchImpl);
  }
  return true;
}

export function handleWgcf(args, env, fetchImpl = fetch) {
  return handleWarpConf(args, env, fetchImpl, {
    name: "CFWG", filename: "mysub-cfwg.conf", emoji: "🔑", command: "/cfwg",
    blurb: "Cloudflare WARP WireGuard",
  });
}

/** /mywg — real MASQUE .json + WireGuard .conf (separate accounts, one
 * device can't be both), private chat only, shared cooldown counts once.
 * Partial failure: send whichever succeeded plus a clear error note. */
export async function handleUsque({ chatId, chatType, userId, isBot }, env, fetchImpl = fetch) {
  if (isBot) return false;
  if (chatType !== "private") {
    return sendText(env, chatId,
      "🚀 For your security, MYWG configs are only generated in a private chat — " +
      "the files contain private keys and an access token. DM me /mywg directly.", fetchImpl);
  }
  const wait = checkCooldown(userId);
  if (wait > 0) {
    return sendText(env, chatId,
      `⏳ Please wait ${wait}s before generating another MYWG config.`, fetchImpl);
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "upload_document" }, fetchImpl)
    .catch(() => null);
  const [masque, warp] = await Promise.allSettled([
    generateUsqueConfig(fetchImpl),
    generateWarpProfile(fetchImpl),
  ]);
  const hiddify = masque.status === "fulfilled"
    ? (() => { try { return { status: "fulfilled",
          value: buildHiddifyMasqueConfig(JSON.parse(masque.value)) }; }
        catch (e) { return { status: "rejected", reason: e }; } })()
    : masque;
  const docs = [
    { result: masque, filename: "mysub-mywg.json", mime: "application/json",
      label: "MASQUE .json (usque / usque-app)",
      caption: "🚀 1/3 — Your MYWG MASQUE config.\n" +
        "Import it into usque-app, or rename to config.json for the usque CLI.\n" +
        "⚠️ It contains a PRIVATE KEY + ACCESS TOKEN — don't share or forward it. " +
        "Delete this message after importing." },
    { result: warp, filename: "mysub-mywg.conf", mime: "text/plain",
      label: "WireGuard .conf",
      caption: "🔑 2/3 — Your MYWG WireGuard config (separate account).\n" +
        "Import it into WireGuard / Hiddify / sing-box.\n" +
        "⚠️ It contains a PRIVATE KEY — don't share or forward it. " +
        "Delete this message after importing." },
    { result: hiddify, filename: "mysub-mywg-hiddify.json", mime: "application/json",
      label: "Hiddify MASQUE .json",
      caption: "📱 3/3 — Your MYWG MASQUE config for Hiddify (v5.5.5+, same account as 1/3).\n" +
        "Import it into Hiddify as a profile (auto HTTP/3 + HTTP/2).\n" +
        "⚠️ It contains a PRIVATE KEY — don't share or forward it. " +
        "Delete this message after importing." },
  ];
  let sentAny = false;
  const failed = [];
  for (const doc of docs) {
    if (doc.result.status !== "fulfilled") { failed.push(doc.label); continue; }
    const sent = await tgDocument(env, chatId, doc.filename, doc.result.value,
      doc.caption, fetchImpl, doc.mime).catch(() => ({ ok: false }));
    if (sent?.ok === true) sentAny = true; else failed.push(doc.label);
  }
  if (failed.length === 0) return true;
  const note = sentAny
    ? `⚠️ The ${failed.join(" and ")} couldn't be generated/sent this time ` +
      "(Cloudflare may be rate-limiting) — the file(s) above are ready to use. " +
      "Run /mywg again later for a fresh set."
    : "⚠️ MYWG generation failed right now (Cloudflare may be rate-limiting). " +
      "Please try /mywg again in a few minutes.";
  const noted = await sendText(env, chatId, note, fetchImpl);
  return sentAny || noted;
}

/** Handle one Telegram update. Returns true if a reply was sent. */
export async function handleUpdate(update, env, fetchImpl = fetch) {
  const cb = update?.callback_query;
  const msg = update?.message;
  const chatId = cb?.message?.chat?.id ?? msg?.chat?.id;
  if (!chatId) return false;

  let payload;
  if (cb) {
    payload = cb.data || "";
    await tg(env, "answerCallbackQuery", { callback_query_id: cb.id }, fetchImpl);
  } else if (typeof msg?.text === "string") {
    payload = msg.text;
  } else {
    return false; // ignore photos/stickers/etc.
  }

  const cmd = String(payload).trim().split(/\s+/, 1)[0].toLowerCase().replace(/@\w+$/, "");
  if (cmd === "/mywg" || cmd === "/usque" || cmd === "/masque" || cmd === "mywg" || cmd === "usque") {
    return handleUsque({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl);
  }
  if (cmd === "/cfwg" || cmd === "/wgcf" || cmd === "cfwg" || cmd === "wgcf") {
    return handleWgcf({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl);
  }

  const reply = await route(payload, fetchImpl);
  const sent = await tg(env, "sendMessage", {
    chat_id: chatId,
    text: reply.text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: reply.reply_markup,
  }, fetchImpl);
  return sent?.ok === true;
}

export function secretMatches(given, expected) {
  if (!given || !expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
