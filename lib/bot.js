// MySub Telegram bot — subscription links published by ath1t/mysub, plus
// /wgcf: a fresh personal Cloudflare WARP WireGuard config per request.
// It never proxies traffic.

import { generateWarpProfile, checkCooldown } from "./wgcf.js";
import { generateUsqueConfig } from "./usque.js";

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
      [btn("🌀 WARP links", "warp"), btn("🔑 Generate WARP", "wgcf")],
      [btn("🚀 MASQUE + conf", "usque"), btn("📊 Stats", "stats")],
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
  return linkMessage("🌀 WARP subscription", "warp.txt",
    "Hiddify-specific WARP config. Import it in Hiddify as a subscription.");
}

export function helpMessage() {
  return {
    text:
      "<b>❓ MySub bot</b>\n\n" +
      "Free proxy subscription links, refreshed automatically.\n\n" +
      "/app — open the Mini App\n" +
      "/sub — all subscription links\n" +
      "/country SG — one country (any 2-letter code)\n" +
      "/warp — WARP subscription links for Hiddify\n" +
      "/wgcf — generate your own personal WARP WireGuard .conf (private chat only)\n" +
      "/usque — generate WARP MASQUE config.json (usque / usque-app) + WireGuard .conf (private chat only)\n" +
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
      "all nodes, by country, WARP links, or generate your own WARP WireGuard config.",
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
  if (c === "/wgcf" || c === "wgcf") return {
    text: "🔑 Send /wgcf in a private chat with me and I'll generate a personal WARP WireGuard config for you.",
    reply_markup: mainMenu(),
  };
  if (c === "/usque" || c === "/masque" || c === "usque") return {
    text: "🚀 Send /usque in a private chat with me and I'll generate a WARP MASQUE config + WireGuard .conf.",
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
 * /wgcf — fresh WARP account + WireGuard .conf, private chat only.
 * The conf (with its private key) goes only to the requesting chat as a
 * document; it is never logged or stored. No retry on ambiguous failure:
 * re-running mints a fresh account instead of risking duplicates.
 */
export async function handleWgcf({ chatId, chatType, userId, isBot }, env, fetchImpl = fetch) {
  if (isBot) return false;
  if (chatType !== "private") {
    return sendText(env, chatId,
      "🔑 For your security, WARP configs are only generated in a private chat — " +
      "the file contains a private key. DM me /wgcf directly.", fetchImpl);
  }
  const wait = checkCooldown(userId);
  if (wait > 0) {
    return sendText(env, chatId,
      `⏳ Please wait ${wait}s before generating another WARP config.`, fetchImpl);
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "upload_document" }, fetchImpl)
    .catch(() => null);
  let profile;
  try {
    profile = await generateWarpProfile(fetchImpl);
  } catch {
    return sendText(env, chatId,
      "⚠️ WARP generation failed right now (Cloudflare may be rate-limiting). " +
      "Please try /wgcf again in a few minutes.", fetchImpl);
  }
  const sent = await tgDocument(env, chatId, "mysub-warp.conf", profile,
    "🔑 Your personal Cloudflare WARP WireGuard config.\n" +
    "Import it into WireGuard / Hiddify / sing-box.\n" +
    "⚠️ It contains a PRIVATE KEY — don't share or forward it. " +
    "Delete this message after importing. Lost it? Run /wgcf for a fresh one.",
    fetchImpl).catch(() => ({ ok: false }));
  if (sent?.ok !== true) {
    return sendText(env, chatId,
      "⚠️ Couldn't send the config file. Please run /wgcf again for a fresh one.", fetchImpl);
  }
  return true;
}

/** /usque — fresh MASQUE config.json + WireGuard .conf (separate accounts,
 * one device can't be both), private chat only, shared cooldown counts once.
 * Partial failure: send whichever succeeded plus a clear error note. */
export async function handleUsque({ chatId, chatType, userId, isBot }, env, fetchImpl = fetch) {
  if (isBot) return false;
  if (chatType !== "private") {
    return sendText(env, chatId,
      "🚀 For your security, MASQUE configs are only generated in a private chat — " +
      "the files contain private keys and an access token. DM me /usque directly.", fetchImpl);
  }
  const wait = checkCooldown(userId);
  if (wait > 0) {
    return sendText(env, chatId,
      `⏳ Please wait ${wait}s before generating another WARP config.`, fetchImpl);
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "upload_document" }, fetchImpl)
    .catch(() => null);
  const [masque, warp] = await Promise.allSettled([
    generateUsqueConfig(fetchImpl),
    generateWarpProfile(fetchImpl),
  ]);
  const docs = [
    { result: masque, filename: "mysub-usque-config.json", mime: "application/json",
      label: "MASQUE config (usque / usque-app)",
      caption: "🚀 1/2 — Your personal Cloudflare WARP MASQUE config.\n" +
        "Import it into usque-app, or rename to config.json for the usque CLI.\n" +
        "⚠️ It contains a PRIVATE KEY + ACCESS TOKEN — don't share or forward it. " +
        "Delete this message after importing." },
    { result: warp, filename: "mysub-warp.conf", mime: "text/plain",
      label: "WireGuard .conf",
      caption: "🔑 2/2 — Your personal Cloudflare WARP WireGuard config (separate account).\n" +
        "Import it into WireGuard / Hiddify / sing-box.\n" +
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
      "(Cloudflare may be rate-limiting) — the other file above is ready to use. " +
      "Run /usque again later for a fresh pair."
    : "⚠️ MASQUE + conf generation failed right now (Cloudflare may be rate-limiting). " +
      "Please try /usque again in a few minutes.";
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
  if (cmd === "/usque" || cmd === "/masque" || cmd === "usque") {
    return handleUsque({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl);
  }
  if (cmd === "/wgcf" || cmd === "wgcf") {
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
