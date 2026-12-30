// MySub Telegram bot — subscription links published by ath1t/mysub, plus
// /cfwg: fresh WireGuard .conf. /mywg: WireGuard .conf + Hiddify MASQUE json.
// It never proxies traffic.

import { generateWarpAccount, checkCooldown, buildShadowrocketLinks, buildAmneziaProfile, buildAmneziaVpnLink, amneziaMtuVariant } from "./wgcf.js";
import { generateUsqueAccount, buildHiddifyMasqueConfig, buildHiddifyPaste } from "./usque.js";
import { checkDurableLimit, GLOBAL_PER_HOUR, USER_PER_DAY } from "./ratelimit.js";
import { isAdmin, recordIssuance, generationGate, adminStats, listRecent,
  getIssuance, setUserBan, terminateIssuance, terminateAll, setService,
  resetLimits, unbanAll, registryConfigured, SERVICES, getExpiryConfig,
  setExpiryDays, encryptionConfigured, maybeSweepExpired,
  setIssuanceLimit, extendIssuance, allocateIssuanceName, issuanceLabel,
  deleteIssuance, countDeadIssuances, deleteDeadIssuances,
  ISSUANCE_NAME_RE, getServerSettings, setServerSetting,
  resetServerSettings, setPendingEdit, getPendingEdit, clearPendingEdit,
  setIssuanceEndpoint } from "./admin.js";
import { scanAndStore, getEdgeScan, myBestEndpoint,
  EDGE_SCAN_STALE_MS } from "./edgescan.js";
import { validateProbePayload, storePhoneProbe, getPhoneProbe,
  phoneBestEndpoint } from "./phoneprobe.js";

/** Server settings + resolved my-best-edge endpoint for generation. */
async function serverForGeneration(env, fetchImpl) {
  const server = await getServerSettings(env, fetchImpl);
  if (server.endpointMode === "mybest")
    server.bestEdgeEndpoint = await myBestEndpoint(env, fetchImpl);
  if (server.endpointMode === "phonebest")
    server.bestEdgeEndpoint = await phoneBestEndpoint(env, fetchImpl);
  return server;
}

export const RAW_BASE = "https://raw.githubusercontent.com/ath1t/mysub/main";
export const MIRROR_BASE = "https://cdn.jsdelivr.net/gh/ath1t/mysub@main";
export const SITE_URL = "https://ath1t.is-a.dev/mysub/";
// Mini App opens the main MySub site; public/app.html stays as fallback page.
export const MINI_APP_URL = SITE_URL;
export const FALLBACK_APP_URL = "https://mysub-bot.vercel.app/app.html";
export const PROBE_APP_URL = "https://mysub-bot.vercel.app/probe.html";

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

// Semantic button colors (Bot API 9.4 `style`: primary=blue main
// action, success=green confirm/positive, danger=red destructive;
// older clients show default). ui_ux_pro_max/hallmark: semantic
// tokens, one meaning per color, not confetti — navigation stays
// unstyled. tg() retries without style if the API rejects it.
const btn = (text, callback_data, style) =>
  ({ text, callback_data, ...(style ? { style } : {}) });
const urlBtn = (text, url) => ({ text, url });
const webAppBtn = (text, url) => ({ text, web_app: { url } });

// UX (ui_ux_pro_max: progressive disclosure, <=5 primary actions,
// predictable back nav; hallmark: subtraction, no decorative clutter).
// Home = the 4 things Thio actually does. Everything else lives one
// level down in "More". Max 2 buttons per row, everywhere.
export function mainMenu() {
  return { inline_keyboard: [
    [btn("🔑 Generate CFWG", "cfwg", "primary"), btn("🚀 Generate MYWG", "mywg", "primary")],
    [btn("🧾 My Keys", "adm:list"), btn("🛠 Admin", "adm:home")],
    [btn("⋯ More", "more")],
  ] };
}
export function moreMenu() {
  return { inline_keyboard: [
    [webAppBtn("📱 Mini App", MINI_APP_URL), urlBtn("🌐 Website", SITE_URL)],
    [btn("🔗 Subscriptions", "sub"), btn("🌍 By country", "country")],
    [btn("🌀 CFWG links", "warp"), btn("📊 Node stats", "stats")],
    [btn("❓ Help", "help"), btn("‹ Back", "menu")],
  ] };
}
const backRow = (to = "menu", label = "‹ Back") => [btn(label, to), btn("🏠 Home", "menu")];

function linkMessage(title, path, note = "") {
  const { main, mirror } = linksFor(path);
  return {
    text:
      `<b>${title}</b>\n\nMain (tap to copy):\n<code>${main}</code>\n\n` +
      `Mirror:\n<code>${mirror}</code>` +
      (note ? `\n\n${note}` : ""),
    reply_markup: {
      inline_keyboard: [
        [urlBtn("Open main", main), urlBtn("Open mirror", mirror)],
        backRow("more"),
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
      "<b>🔗 Subscriptions</b>\n\n" +
      `<b>All nodes</b>\n<code>${base.main}</code>\nMirror:\n<code>${base.mirror}</code>\n\n` +
      `<b>Top 100</b>\n<code>${top.main}</code>\n\n` +
      `<b>Clash</b>\n<code>${clash.main}</code>\n\n` +
      `<b>sing-box</b>\n<code>${singbox.main}</code>\n\n` +
      "<i>Tap a link to copy. Use the mirror if raw.githubusercontent.com is blocked.</i>",
    reply_markup: { inline_keyboard: [[btn("🌍 By country", "country")], backRow("more")] },
  };
}

export function countryMenu() {
  const rows = [];
  for (let i = 0; i < POPULAR_COUNTRIES.length; i += 2) {
    rows.push(POPULAR_COUNTRIES.slice(i, i + 2).map(([cc, label]) => btn(label, `cc:${cc}`)));
  }
  rows.push(backRow("more"));
  return {
    text:
      "<b>🌍 By country</b>\n\nPick one, or send <code>/country SG</code> (any 2-letter code).\n" +
      "<i>Country = GeoIP of the node ingress IP, not a guaranteed exit.</i>",
    reply_markup: { inline_keyboard: rows },
  };
}

export function countryMessage(ccRaw) {
  const cc = String(ccRaw || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) {
    return {
      text: "Send a 2-letter country code, e.g. <code>/country SG</code>.",
      reply_markup: { inline_keyboard: [[btn("🌍 Country list", "country")], backRow("more")] },
    };
  }
  return linkMessage(`${flag(cc)} ${cc} subscription`, `country/${cc}.txt`,
    "<i>Empty file = no nodes for that country right now; try Top 100.</i>");
}

export function warpMessage() {
  return linkMessage("🌀 CFWG links", "warp.txt",
    "<i>Import in Hiddify as a subscription.</i>");
}

export function helpMessage() {
  return {
    text:
      "<b>❓ Help</b>\n\n" +
      "<b>Generate</b>\n" +
      "/cfwg — WireGuard conf\n" +
      "/mywg — conf + Hiddify paste + file\n\n" +
      "<b>Manage</b>\n" +
      "/keys — your keys, one by one\n" +
      "/delete MYWG01AA — delete a key completely\n" +
      "/admin — panel & settings\n\n" +
      "<b>Links</b>\n" +
      "/sub · /country SG · /warp · /stats\n\n" +
      "<i>Private bot. Keys expire by default; manage limits per key in /keys.</i>",
    reply_markup: { inline_keyboard: [backRow("more")] },
  };
}

export function startMessage() {
  return {
    text: "<b>MySub</b>\nGenerate a key, or manage the ones you have.",
    reply_markup: mainMenu(),
  };
}

export function moreMessage() {
  return { text: "<b>More</b>\nSubscriptions, links and stats.", reply_markup: moreMenu() };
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
      text: "<b>📊 Node stats</b>\nUnavailable right now — links still work.",
      reply_markup: { inline_keyboard: [backRow("more")] },
    };
  }
  return {
    text:
      "<b>📊 Node stats</b>\n\n" +
      `Total nodes   <b>${manifest.count.toLocaleString("en-US")}</b>\n` +
      `Top-latency   <b>${manifest.top ?? "—"}</b>\n\n` +
      "<i>Lists refresh automatically.</i>",
    reply_markup: { inline_keyboard: [[btn("🔗 Subscriptions", "sub")], backRow("more")] },
  };
}

/** Route a command/callback payload to a reply. Pure except stats fetch. */
export async function route(payload, fetchImpl = fetch) {
  const [cmd, arg] = String(payload || "").trim().split(/\s+/, 2);
  const c = cmd.toLowerCase().replace(/@\w+$/, "");
  if (c === "/start" || c === "menu" || c === "/app") return startMessage();
  if (c === "more") return moreMessage();
  if (c === "/help" || c === "help") return helpMessage();
  if (c === "/sub" || c === "/subscription" || c === "sub") return subscriptionMessage();
  if (c === "/country" || c === "country") return arg ? countryMessage(arg) : countryMenu();
  if (c.startsWith("cc:")) return countryMessage(c.slice(3));
  if (c === "/warp" || c === "warp") return warpMessage();
  if (c === "/cfwg" || c === "/wgcf" || c === "cfwg" || c === "wgcf") return {
    text: "🔑 Send /cfwg in a private chat to generate.",
    reply_markup: mainMenu(),
  };
  if (c === "/mywg" || c === "/usque" || c === "/masque" || c === "mywg" || c === "usque") return {
    text: "🚀 Send /mywg in a private chat to generate.",
    reply_markup: mainMenu(),
  };
  if (c === "/stats" || c === "stats") return statsMessage(fetchImpl);
  return {
    text: "Pick an option below.",
    reply_markup: mainMenu(),
  };
}

export function stripButtonStyles(markup) {
  if (!markup?.inline_keyboard) return markup;
  return { inline_keyboard: markup.inline_keyboard.map((row) =>
    row.map(({ style, ...b }) => b)) };
}
const hasButtonStyles = (markup) => Boolean(markup?.inline_keyboard
  ?.some((row) => row.some((b) => b.style)));

async function tg(env, method, body, fetchImpl) {
  const call = (b) => fetchImpl(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(b),
    signal: AbortSignal.timeout(10000),
  }).then((res) => res.json().catch(() => ({ ok: false })));
  const out = await call(body);
  // Graceful fallback: if the API rejects styled buttons, resend the
  // same message unstyled (rejected = nothing was sent, safe retry).
  if (out?.ok !== true && hasButtonStyles(body?.reply_markup)) {
    return call({ ...body, reply_markup: stripButtonStyles(body.reply_markup) });
  }
  return out;
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Label + copyable code block. Telegram tap-to-copy works on <pre>.
 * Configs are ~0.4-0.9 KB, well under the 4096-char message limit. */
export function codeMessage(label, content) {
  return label + "\n<pre>" + escapeHtml(String(content).replace(/\n$/, "")) + "</pre>";
}

async function sendCode(env, chatId, label, content, fetchImpl) {
  const sent = await tg(env, "sendMessage", {
    chat_id: chatId, text: codeMessage(label, content), parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[btn("🏠 Home", "menu")]] },
  }, fetchImpl).catch(() => ({ ok: false }));
  return sent?.ok === true;
}

/** Shadowrocket test variants: one message, each link its own
 * tap-to-copy <pre> block, labelled SR-1..SR-5 in test order. */
async function sendShadowrocket(env, chatId, label, links, fetchImpl) {
  const text = label + "\n" + links.map(l =>
    `<b>${escapeHtml(l.label)}</b>\n<pre>${escapeHtml(l.link)}</pre>`).join("\n");
  const sent = await tg(env, "sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[btn("🏠 Home", "menu")]] },
  }, fetchImpl).catch(() => ({ ok: false }));
  return sent?.ok === true;
}

/** AmneziaWG: conf block + vpn:// link block, one message. */
async function sendAmnezia(env, chatId, label, conf, fetchImpl) {
  const text = label + "\n<b>AWG-1 · MTU 1280</b>\n<pre>" + escapeHtml(conf.replace(/\n$/,"")) + "</pre>\n" +
    "<b>vpn:// link (AWG-1)</b>\n<pre>" + escapeHtml(buildAmneziaVpnLink(conf)) + "</pre>\n" +
    "<b>AWG-2 · MTU 1200</b> — if Facebook/sites hang, delete AWG-1 in app, import this:\n<pre>" +
    escapeHtml(amneziaMtuVariant(conf).replace(/\n$/,"")) + "</pre>";
  const sent = await tg(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[btn("🏠 Home", "menu")]] } }, fetchImpl).catch(() => ({ ok: false }));
  return sent?.ok === true;
}

/** Hiddify config as document file: paste-JSON import fails in
 * SingboxParser on iOS 5.9.15 ("got string"), file import works. */
async function sendDocument(env, chatId, filename, content, caption, fetchImpl) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("document", new Blob([content], { type: "application/json" }), filename);
  form.append("caption", caption);
  form.append("parse_mode", "HTML");
  form.append("reply_markup", JSON.stringify({ inline_keyboard: [[btn("🏠 Home", "menu")]] })); // unstyled: no fallback needed
  const res = await fetchImpl(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, {
    method: "POST", body: form, signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  const sent = await res?.json().catch(() => ({ ok: false }));
  return sent?.ok === true;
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
 * The conf (with its private key) goes only to the requesting chat as
 * copyable text; it is never logged or stored. No retry on ambiguous failure:
 * re-running mints a fresh account instead of risking duplicates.
 */
async function handleWarpConf({ chatId, chatType, userId, isBot }, env, fetchImpl, brand) {
  const { name, emoji, command, blurb } = brand;
  if (isBot) return false;
  if (chatType !== "private") {
    return sendText(env, chatId,
      emoji + " For your security, " + name + " configs are only generated in a private chat — " +
      "it contains a private key. DM me " + command + " directly.", fetchImpl);
  }
  const admin = isAdmin(userId, env);
  const gate = await generationGate(env, "cfwg", userId, fetchImpl);
  if (!admin && !gate.ok) return sendText(env, chatId, gate.reason === "banned"
    ? "⛔ Generation is disabled for your account." : gate.reason === "off"
    ? "🛠 " + name + " generation is temporarily off. Try again later."
    : "⏳ Generation is unavailable right now. Please try again later.", fetchImpl);
  const wait = admin ? 0 : checkCooldown(userId);
  if (wait > 0) {
    return sendText(env, chatId,
      `⏳ Please wait ${wait}s before generating another ${name} config.`, fetchImpl);
  }
  const limit = admin ? { ok: true } : await checkDurableLimit(userId, 1, env, fetchImpl);
  if (!limit.ok) {
    return sendText(env, chatId, limit.reason === "user"
      ? "⏳ Daily limit reached for your account. Please try again tomorrow."
      : "⏳ Generation is busy right now (global limit). Please try again later.", fetchImpl);
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" }, fetchImpl)
    .catch(() => null);
  let profile, account, reg;
  try {
    ({ profile, account, reg } = await generateWarpAccount(fetchImpl,
      { useFreeport: gate.freeport !== false,
        server: await serverForGeneration(env, fetchImpl) }));
  } catch {
    return sendText(env, chatId,
      "⚠️ " + name + " generation failed right now (Cloudflare may be rate-limiting). " +
      "Please try " + command + " again in a few minutes.", fetchImpl);
  }
  const expiry = await getExpiryConfig(env, fetchImpl);
  const expiryLine = expiry.enforceable && account
    ? ` · ⏳ ${expiry.days}d` : "";
  const issName = await allocateIssuanceName(env, "cfwg", fetchImpl);
  const sent = await sendCode(env, chatId,
    `<b>${emoji} ${issName || name + " conf"}</b>${expiryLine}\n` +
    "Tap to copy → paste into WireGuard / Shadowrocket / Hiddify.\n" +
    "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>",
    profile, fetchImpl);
  if (!sent) {
    return sendText(env, chatId,
      "⚠️ Couldn't send the config. Please run " + command + " again for a fresh one.", fetchImpl);
  }
  if (reg) await sendShadowrocket(env, chatId,
    `<b>🚀 ${issName || name} Shadowrocket</b>${expiryLine}\n` +
    "Try SR-1 → SR-5 in order: tap a block to copy → Shadowrocket Add Server from clipboard → connect. Tell me which connects.\n" +
    "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>",
    buildShadowrocketLinks(reg, issName || name, await serverForGeneration(env, fetchImpl)), fetchImpl);
  if (reg) await sendAmnezia(env, chatId,
    `<b>🛡 ${issName || name} AmneziaWG</b>${expiryLine}\n` +
    "For AmneziaVPN / AmneziaWG app: import AWG-1 first. IPv4-only + DNS 1.1.1.1 (fixes Facebook hang).\n" +
    "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>",
    buildAmneziaProfile(reg, await serverForGeneration(env, fetchImpl)), fetchImpl);
  await recordIssuance(env, { type: "cfwg", userId, account, name: issName,
    endpoint: (profile.match(/^Endpoint = (.+)$/m) || [])[1] }, fetchImpl);
  return true;
}

export function handleWgcf(args, env, fetchImpl = fetch) {
  return handleWarpConf(args, env, fetchImpl, {
    name: "CFWG", emoji: "🔑", command: "/cfwg",
    blurb: "Cloudflare WARP WireGuard",
  });
}

/** /mywg — WireGuard .conf + Hiddify MASQUE .json (separate accounts,
 * one device can't be both; MASQUE enrollment is internal, only the
 * Hiddify config is sent), private chat only, shared cooldown once.
 * Partial failure: send whichever succeeded plus a clear error note. */
export async function handleUsque({ chatId, chatType, userId, isBot }, env, fetchImpl = fetch) {
  if (isBot) return false;
  if (chatType !== "private") {
    return sendText(env, chatId,
      "🚀 For your security, MYWG configs are only generated in a private chat — " +
      "the configs contain private keys. DM me /mywg directly.", fetchImpl);
  }
  const admin = isAdmin(userId, env);
  const gate = await generationGate(env, "mywg", userId, fetchImpl);
  if (!admin && !gate.ok) return sendText(env, chatId, gate.reason === "banned"
    ? "⛔ Generation is disabled for your account." : gate.reason === "off"
    ? "🛠 MYWG generation is temporarily off. Try again later."
    : "⏳ Generation is unavailable right now. Please try again later.", fetchImpl);
  const wait = admin ? 0 : checkCooldown(userId);
  if (wait > 0) {
    return sendText(env, chatId,
      `⏳ Please wait ${wait}s before generating another MYWG config.`, fetchImpl);
  }
  const limit = admin ? { ok: true } : await checkDurableLimit(userId, 2, env, fetchImpl);
  if (!limit.ok) {
    return sendText(env, chatId, limit.reason === "user"
      ? "⏳ Daily limit reached for your account. Please try again tomorrow."
      : "⏳ Generation is busy right now (global limit). Please try again later.", fetchImpl);
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" }, fetchImpl)
    .catch(() => null);
  const server = await serverForGeneration(env, fetchImpl);
  const [masque, warp] = await Promise.allSettled([
    generateUsqueAccount(fetchImpl),
    generateWarpAccount(fetchImpl, { useFreeport: gate.freeport !== false, server }),
  ]);
  const expiry = await getExpiryConfig(env, fetchImpl);
  const expiryLine = expiry.enforceable ? ` · ⏳ ${expiry.days}d` : "";
  const confName = warp.status === "fulfilled"
    ? await allocateIssuanceName(env, "mywg-conf", fetchImpl) : null;
  const hidName = masque.status === "fulfilled"
    ? await allocateIssuanceName(env, "mywg-hiddify", fetchImpl) : null;
  const hiddify = masque.status === "fulfilled"
    ? (() => { try { return { status: "fulfilled", account: masque.value.account,
          value: buildHiddifyMasqueConfig(JSON.parse(masque.value.config),
            hidName || "MYWG Hiddify", server) }; }
        catch (e) { return { status: "rejected", reason: e }; } })()
    : masque;
  const hiddifyPaste = masque.status === "fulfilled"
    ? (() => { try { return { status: "fulfilled", account: masque.value.account,
          value: buildHiddifyPaste(JSON.parse(masque.value.config),
            hidName || "MYWG Hiddify", server) }; }
        catch (e) { return { status: "rejected", reason: e }; } })()
    : masque;
  const mywgConf = warp.status === "fulfilled"
    ? { status: "fulfilled", account: warp.value.account,
        value: warp.value.profile } : warp;
  const srLink = warp.status === "fulfilled" && warp.value.reg
    ? { status: "fulfilled", account: warp.value.account, noRecord: true,
        value: buildShadowrocketLinks(warp.value.reg, confName || "MYWG", server) }
    : { status: "rejected" };
  const docs = [
    { result: mywgConf, label: "MYWG conf", name: confName, type: "mywg-conf",
      caption: `<b>🔑 1/5 ${confName || "MYWG conf"}</b>${expiryLine}\n` +
        "Tap to copy → paste into WireGuard / Hiddify.\n" +
        "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>" },
    { result: srLink, label: "MYWG Shadowrocket", name: confName, type: "mywg-conf", noRecord: true, sr: true,
      caption: `<b>🚀 2/5 ${confName || "MYWG"} Shadowrocket</b>${expiryLine}\n` +
        "Try SR-1 → SR-5 in order: tap a block to copy → Shadowrocket Add Server from clipboard → connect. Tell me which connects.\n" +
        "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>" },
    { result: warp.status === "fulfilled" && warp.value.reg
        ? { status: "fulfilled", account: warp.value.account, noRecord: true,
            value: buildAmneziaProfile(warp.value.reg, server) }
        : { status: "rejected" },
      label: "MYWG AmneziaWG", name: confName, type: "mywg-conf", noRecord: true, awg: true,
      caption: `<b>🛡 3/5 ${confName || "MYWG"} AmneziaWG</b>${expiryLine}\n` +
        "For AmneziaVPN / AmneziaWG app: import AWG-1 first. IPv4-only + DNS 1.1.1.1 (fixes Facebook hang).\n" +
        "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>" },
    { result: hiddifyPaste, label: "MYWG Hiddify paste", name: hidName, type: "mywg-hiddify",
      caption: `<b>📱 4/5 ${hidName || "MYWG Hiddify"}</b>${expiryLine}\n` +
        "Tap code block to copy → Hiddify Add profile → Clipboard. Name auto-set.\n" +
        "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>" },
    { result: hiddify, label: "MYWG Hiddify file", name: hidName, type: "mywg-hiddify", noRecord: true,
      file: hidName ? `${hidName}.json` : "MYWG Hiddify.json",
      caption: `<b>📁 5/5 ${hidName || "MYWG Hiddify"} file (backup)</b>${expiryLine}\n` +
        "Only if paste fails: open file → import into Hiddify.\n" +
        "<i>⚠️ PRIVATE KEY — don't share; delete after importing.</i>" },
  ];
  let sentAny = false;
  const failed = [];
  const recordedAccounts = new Set();
  for (const doc of docs) {
    if (doc.result.status !== "fulfilled") { failed.push(doc.label); continue; }
    const sent = doc.file
      ? await sendDocument(env, chatId, doc.file, doc.result.value, doc.caption, fetchImpl)
      : doc.sr
        ? await sendShadowrocket(env, chatId, doc.caption, doc.result.value, fetchImpl)
        : doc.awg
          ? await sendAmnezia(env, chatId, doc.caption, doc.result.value, fetchImpl)
        : await sendCode(env, chatId, doc.caption, doc.result.value, fetchImpl);
    if (sent) { sentAny = true;
      // Record once per Cloudflare account if ANY copy was delivered
      // (paste + file share one MASQUE account): if paste send fails
      // but file lands, the device must still be tracked so
      // terminate/delete/expire can really kill it.
      const acctId = doc.result.account?.id;
      if (!acctId || !recordedAccounts.has(acctId)) {
        if (acctId) recordedAccounts.add(acctId);
        await recordIssuance(env, { type: doc.type, name: doc.name,
          userId, account: doc.result.account,
          endpoint: (String(doc.result.value).match(/Endpoint = (.+)/) || [])[1] || "masque" }, fetchImpl);
      }
    } else failed.push(doc.label);
  }
  if (failed.length === 0) return true;
  const note = sentAny
    ? `⚠️ The ${failed.join(" and ")} couldn't be generated/sent this time ` +
      "(Cloudflare may be rate-limiting) — the config(s) above are ready to use. " +
      "Run /mywg again later for a fresh set."
    : "⚠️ MYWG generation failed right now (Cloudflare may be rate-limiting). " +
      "Please try /mywg again in a few minutes.";
  const noted = await sendText(env, chatId, note, fetchImpl);
  return sentAny || noted;
}


const TERMINATE_NOTE = "<i>Terminate deletes the device (new keys); old keys are soft-only.</i>";
const expiryText = (r) => r.expires_at
  ? `expires ${issTime(r.expires_at)}` : "no expiry";

export function adminMenu() {
  return { inline_keyboard: [
    [btn("🧾 My Keys", "adm:list"), btn("📊 Stats", "adm:stats")],
    [btn("⚙️ Settings", "adm:settings"), btn("🏠 Home", "menu")],
  ] };
}

async function adminReply(env, chatId, text, fetchImpl, markup = adminMenu(), ui = null) {
  // Interactive: navigation/callbacks edit the same message in place;
  // commands (no ui.messageId) send a fresh message. Edit failure
  // (old/deleted message) falls back to send; "not modified" = success.
  if (ui?.messageId) {
    const edited = await tg(env, "editMessageText", { chat_id: chatId,
      message_id: ui.messageId, text, parse_mode: "HTML",
      disable_web_page_preview: true, reply_markup: markup }, fetchImpl);
    if (edited?.ok === true || /not modified/i.test(edited?.description || "")) return true;
  }
  const sent = await tg(env, "sendMessage", { chat_id: chatId, text,
    parse_mode: "HTML", disable_web_page_preview: true, reply_markup: markup }, fetchImpl);
  return sent?.ok === true;
}

// Per-issuance (one-by-one) management. Callback data stays far under
// Telegram's 64-byte limit: "adm:termok:" + 8-hex ID = 19 bytes.
const issTime = (ts) => new Date(ts).toISOString().slice(0, 16).replace("T", " ") + "Z";
const issLine = (r) =>
  `${r.status === "active" ? "🟢" : "⚪"} <code>${issuanceLabel(r)}</code> ${escapeHtml(r.type)}${r.banned ? " 👤🚫" : ""}` +
  `\n     ${expiryText(r)}`;
function issButtons(r) { // list row: open + quick terminate (max 2)
  const row = [btn(`ℹ️ ${issuanceLabel(r)}`, `adm:view:${r.id}`)];
  if (r.status === "active") row.push(btn("🛑 Terminate", `adm:term:${r.id}`, "danger"));
  return row;
}
function issDetailButtons(r) { // detail: terminate + ban/unban
  const row = [];
  if (r.status === "active") row.push(btn("🛑 Terminate", `adm:term:${r.id}`, "danger"));
  row.push(r.banned ? btn("🔓 Unban user", `adm:uban:${r.id}`, "success")
                    : btn("👤 Ban user", `adm:ban:${r.id}`, "danger"));
  return row;
}
const backToKeys = [btn("‹ My Keys", "adm:list"), btn("🛠 Admin", "adm:home")];
// Full per-key control rows for the detail view (active keys only).
function issControlRows(r) {
  if (r.status !== "active") return [];
  return [
    [btn("⏳ Limit 1d", `adm:lim:${r.id}:1`), btn("⏳ Limit 7d", `adm:lim:${r.id}:7`)],
    [btn("⏳ Limit 30d", `adm:lim:${r.id}:30`), btn("⏳ Limit 90d", `adm:lim:${r.id}:90`)],
    [btn("♾️ Unlimited", `adm:unlim:${r.id}`, "success"), btn("🔄 Extend +30d", `adm:ext:${r.id}`)],
    [btn("🚫 Expire now", `adm:expnow:${r.id}`, "danger")],
  ];
}
const issDeleteRow = (r) => [btn("🗑 Delete completely", `adm:del:${r.id}`, "danger")];
const limitNote = (r) => r.enforceable
  ? "<i>Device auto-deleted at expiry.</i>"
  : "<i>⚠️ Soft-only: no retained credentials, device can't be deleted.</i>";
// Settings keyboard: live service toggles + default-expiry presets.
function settingsKeyboard(st) {
  const tog = (svc) => btn(`${svc} ${st.services[svc] === "on" ? "🟢" : "🔴"}`,
    `adm:tog:${svc}`, st.services[svc] === "on" ? "success" : "danger");
  return { inline_keyboard: [
    [tog("global"), tog("cfwg")],
    [tog("mywg"), tog("freeport")],
    [btn("⏳ Default: never", "adm:setexp:0"), btn("⏳ Default: 7d", "adm:setexp:7")],
    [btn("⏳ Default: 30d", "adm:setexp:30"), btn("⏳ Default: 90d", "adm:setexp:90")],
    [btn("♻️ Reset limits", "adm:reset"), btn("🔓 Unban all", "adm:unban", "success")],
    [btn("🖥 Server editor", "adm:server", "primary")],
    [btn("🛑 Terminate all", "adm:termall", "danger")],
    [btn("🗑 Delete terminated/expired", "adm:cleanup", "danger")],
    [btn("‹ Admin", "adm:home"), btn("🏠 Home", "menu")],
  ] };
}

const SERVER_FIELDS = {
  customEndpoint: ["Custom endpoint", "host:port — e.g. <code>162.159.192.1:2408</code>"],
  portOverride: ["Port override", "1-65535, or <code>off</code>"],
  dns: ["DNS servers", "comma separated — e.g. <code>1.1.1.1, 1.0.0.1</code>"],
  mtu: ["MTU", "576-1500 — e.g. <code>1280</code>"],
  keepalive: ["PersistentKeepalive", "0-300 seconds — e.g. <code>25</code>"],
};
export function serverEditorMessage(sv, scan = null, phone = null) {
  const mark = (m) => sv.endpointMode === m ? " ✓" : "";
  return {
    text: "<b>🖥 Server editor</b>\n<i>Applies to new CFWG/MYWG keys only.</i>\n\n" +
      `Endpoint   <b>${sv.endpointMode}</b>${sv.endpointMode === "custom" ? " · <code>" + escapeHtml(sv.customEndpoint) + "</code>" : ""}\n` +
      `Port       <b>${sv.portOverride ?? "default"}</b>\n` +
      `DNS        <code>${escapeHtml(sv.dns)}</code>\n` +
      `MTU        <b>${sv.mtu}</b> · Keepalive <b>${sv.keepalive}s</b>\n` +
      `AllowedIPs <b>${sv.allowedIps === "v4" ? "IPv4 only" : "IPv4+IPv6"}</b>\n` +
      `Hiddify    scanner <b>${sv.scanner ? "on" : "off"}</b> · vhttp <b>${sv.vhttp}</b>` +
      (scan ? `\nMy best    <code>${escapeHtml(scan.best || "none yet")}</code> · scanned ${new Date(scan.at).toISOString().slice(0, 16).replace("T", " ")} UTC` : "") +
      (phone ? `\nPhone best <code>${escapeHtml(phone.best || "none reachable")}</code> · probed ${new Date(phone.at).toISOString().slice(0, 16).replace("T", " ")} UTC` : ""),
    reply_markup: { inline_keyboard: [
      [btn(`📌 Fixed engage${mark("fixed")}`, "adm:srv:mode:fixed"),
       btn(`🏆 My best edge${mark("mybest")}`, "adm:srv:mode:mybest")],
      [btn(`📱 Phone best${mark("phonebest")}`, "adm:srv:mode:phonebest"),
       btn(`🌐 Freeport best${mark("freeport")}`, "adm:srv:mode:freeport")],
      [webAppBtn("📱 Phone probe", PROBE_APP_URL),
       btn("🔍 Scan edges", "adm:scanedges", "primary")],
      [btn(`✏️ Custom${mark("custom")}`, "adm:srv:mode:custom"),
       btn("✏️ Custom endpoint", "adm:srv:edit:customEndpoint")],
      [btn("✏️ Port override", "adm:srv:edit:portOverride"),
       btn("✏️ DNS", "adm:srv:edit:dns")],
      [btn("✏️ MTU", "adm:srv:edit:mtu"),
       btn("✏️ Keepalive", "adm:srv:edit:keepalive")],
      [btn(`AllowedIPs: ${sv.allowedIps}`, "adm:srv:allowed"),
       btn(`Scanner: ${sv.scanner ? "on" : "off"}`, "adm:srv:scanner",
         sv.scanner ? "success" : "danger")],
      [btn(`vhttp: ${sv.vhttp}`, "adm:srv:vhttp"),
       btn("♻️ Reset defaults", "adm:srv:reset", "danger")],
      [btn("‹ Settings", "adm:settings"), btn("🏠 Home", "menu")],
    ] },
  };
}
/** Admin panel. Non-admins get the generic fallback (no hint). */
export async function handleAdmin({ chatId, userId }, env, fetchImpl, payload, ui = null) {
  const reply = (text, a, b) => adminReply(env, chatId, text, fetchImpl,
    b ?? (a && typeof a === "object" ? a : undefined), ui);
  if (!isAdmin(userId, env)) return null; // caller sends generic reply
  const [cmd, arg, arg2] = String(payload || "").trim().split(/\s+/);
  const c = cmd.toLowerCase();
  if (!registryConfigured(env)) {
    return reply(
      "🛠 <b>Admin</b>\nRegistry not configured (UPSTASH_REDIS_REST_* unset) — panel data unavailable.");
  }
  // One-by-one callbacks: adm:view|term|termok|ban|uban:<8-hex id>.
  // Admin gate above already applied; malformed IDs fall through safely.
  const limCb = c.match(/^adm:lim:([0-9a-f]{8}):(1|7|30|90)$/);
  if (limCb) {
    const [, id, d] = limCb;
    const r = await setIssuanceLimit(env, id, Number(d), fetchImpl);
    return reply( r.ok
      ? `⏳ <code>${id}</code> limited to <b>${d} day(s)</b> — expires ${issTime(r.expires_at)}.\n${limitNote(r)}`
      : `⚠️ Limit failed: ${r.reason}.`, { inline_keyboard: [backToKeys] });
  }
  const per = c.match(/^adm:(view|term|termok|ban|uban|unlim|ext|expnow|expok|del|delok):([0-9a-f]{8})$/);
  if (per) {
    const [, action, id] = per;
    const item = await getIssuance(env, id, fetchImpl);
    if (!item) return reply(
      `⚠️ Issuance <code>${id}</code> not found (registry may be unavailable).`,
      fetchImpl, { inline_keyboard: [backToKeys] });
    if (action === "view") {
      return reply(
        `<b>ℹ️ ${issuanceLabel(item)}</b>\n\n` +
        `Type      ${escapeHtml(item.type)}\n` +
        `Status    ${item.status === "active" ? "🟢 active" : "⚪ terminated"}\n` +
        `Issued    ${issTime(item.ts)}\n` +
        `Expiry    ${expiryText(item)}\n` +
        `Endpoint  <code>${escapeHtml(item.endpoint || "-")}</code>\n` +
        `User      ${item.banned ? "👤🚫 banned" : "not banned"}\n\n` + TERMINATE_NOTE, fetchImpl,
        { inline_keyboard: [issDetailButtons(item), ...issControlRows(item), issDeleteRow(item), [btn("✏️ Edit endpoint", `adm:editend:${item.id}`)], backToKeys] });
    }
    if (action === "term") { // confirm step — nothing terminated yet
      if (item.status !== "active") return reply(
        `🛑 <code>${id}</code> is already terminated.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      return reply(
        `<b>🛑 Terminate ${issuanceLabel(item)}?</b>\nRevokes this key only + bans its user.\n${TERMINATE_NOTE}`,
        fetchImpl, { inline_keyboard: [[
          btn("✅ Yes, terminate", `adm:termok:${id}`, "success"), btn("❌ Cancel", "adm:list")]] });
    }
    if (action === "termok") {
      const r = await terminateIssuance(env, id, fetchImpl);
      return reply( r.ok
        ? `🛑 Terminated <code>${id}</code>${r.already ? " (already)" : ""} — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only (no retained credentials)"}; user banned from reissue. Other issuances untouched.\n${TERMINATE_NOTE}`
        : `⚠️ Terminate failed: ${r.reason}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
    }
    if (action === "unlim") {
      const r = await setIssuanceLimit(env, id, null, fetchImpl);
      return reply( r.ok
        ? `♾️ <code>${id}</code> is now <b>unlimited</b> — no expiry.`
        : `⚠️ Unlimit failed: ${r.reason}.`, { inline_keyboard: [backToKeys] });
    }
    if (action === "ext") {
      const r = await extendIssuance(env, id, 30, fetchImpl);
      return reply( r.ok
        ? `🔄 <code>${id}</code> extended <b>+30d</b> — expires ${issTime(r.expires_at)}.\n${limitNote(r)}`
        : `⚠️ Extend failed: ${r.reason}.`, { inline_keyboard: [backToKeys] });
    }
    if (action === "expnow") { // confirm step
      if (item.status !== "active") return reply(
        `🚫 <code>${id}</code> is already ${item.status}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      return reply(
        `<b>🚫 Expire ${issuanceLabel(item)} now?</b>\nDevice deleted immediately; no ban.\n${TERMINATE_NOTE}`,
        fetchImpl, { inline_keyboard: [[
          btn("✅ Yes, expire now", `adm:expok:${id}`, "success"), btn("❌ Cancel", "adm:list")]] });
    }
    if (action === "expok") {
      const r = await terminateIssuance(env, id, fetchImpl, { reason: "expired" });
      return reply( r.ok
        ? `🚫 Expired <code>${id}</code> now — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only (no retained credentials)"}; no reissue ban.`
        : `⚠️ Expire failed: ${r.reason}.`, { inline_keyboard: [backToKeys] });
    }
    if (action === "del") { // confirm step — nothing deleted yet
      return reply(
        `<b>🗑 Delete ${issuanceLabel(item)} completely?</b>\n` +
        "Device deleted (if retained) + record, name and stats removed. " +
        "<b>Irreversible.</b> No reissue ban.",
        fetchImpl, { inline_keyboard: [[
          btn("✅ Yes, delete completely", `adm:delok:${id}`, "success"), btn("❌ Cancel", "adm:list")]] });
    }
    if (action === "delok") {
      const r = await deleteIssuance(env, id, fetchImpl);
      return reply( r.ok
        ? `🗑 Deleted <code>${issuanceLabel(r.item)}</code> completely — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED; " : r.softOnly ? "soft-only (no retained credentials); " : ""}` +
          "record, name and stats removed."
        : `⚠️ Delete failed: ${r.reason}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
    }
    const ban = action === "ban";
    const ok = await setUserBan(env, item.user, ban, fetchImpl);
    return reply( ok
      ? `${ban ? "👤🚫 User banned" : "🔓 User unbanned"} (issuance <code>${id}</code>). ` +
        `Issuance status unchanged: <b>${item.status}</b>.`
      : "⚠️ Ban update failed (registry unavailable).", fetchImpl,
      { inline_keyboard: [backToKeys] });
  }
  if (c === "/limit" || c === "/unlimit") {
    const unlimited = c === "/unlimit" || String(arg2 || "").toLowerCase() === "unlimited";
    const days = unlimited ? null : Number(arg2);
    if (!(/^[0-9a-f]{8}$/i.test(String(arg || "")) ||
          ISSUANCE_NAME_RE.test(String(arg || "").toUpperCase())) ||
        (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650))) {
      return reply(
        "Usage: <code>/limit &lt;name|id&gt; &lt;days|unlimited&gt;</code> · <code>/unlimit &lt;name|id&gt;</code> (e.g. MYWG01AA)",
        fetchImpl);
    }
    const r = await setIssuanceLimit(env, arg, days, fetchImpl);
    return reply( r.ok
      ? (days === null
          ? `♾️ <code>${arg}</code> is now <b>unlimited</b> — no expiry.`
          : `⏳ <code>${arg}</code> limited to <b>${days} day(s)</b> — expires ${issTime(r.expires_at)}.\n${limitNote(r)}`)
      : `⚠️ Limit failed: ${r.reason}.`);
  }
  const togCb = c.match(/^adm:tog:(global|cfwg|mywg|freeport)$/);
  if (togCb) {
    const st0 = await adminStats(env, fetchImpl);
    if (!st0) return reply( "⚠️ Registry unavailable.");
    const svc = togCb[1];
    const on = st0.services[svc] !== "on"; // flip
    const ok = await setService(env, svc, on, fetchImpl);
    if (!ok) return reply( "⚠️ Toggle failed.");
    // fall through to settings view below with fresh state
  }
  const setExpCb = c.match(/^adm:setexp:(0|7|30|90)$/);
  if (setExpCb) {
    const ok = await setExpiryDays(env, Number(setExpCb[1]), fetchImpl);
    if (!ok) return reply( "⚠️ Set expiry failed.");
    // fall through to settings view below
  }
  if (c === "/delete") { // confirm required, same as the button
    const item = arg ? await getIssuance(env, arg, fetchImpl) : null;
    if (!item) return reply(
      `⚠️ Delete failed: not-found. Usage: <code>/delete &lt;name|id&gt;</code> (e.g. MYWG01AA)`);
    return reply(
      `<b>🗑 Delete ${issuanceLabel(item)} completely?</b>\n` +
      "Device deleted (if retained) + record, name and stats removed. " +
      "<b>Irreversible.</b> No reissue ban.",
      fetchImpl, { inline_keyboard: [[
        btn("✅ Yes, delete completely", `adm:delok:${item.id}`, "success"), btn("❌ Cancel", "adm:list")]] });
  }
  if (c === "adm:cleanup") { // danger zone: confirm with count
    const n = await countDeadIssuances(env, fetchImpl);
    if (n === null) return reply( "⚠️ Registry unavailable.");
    if (n === 0) return reply(
      "🗑 No terminated/expired records to delete.", fetchImpl,
      { inline_keyboard: [[btn("⚙️ Settings", "adm:settings"), btn("🏠 Home", "menu")]] });
    return reply(
      `<b>🗑 Delete ${n} terminated/expired record(s) completely?</b>\n` +
      "Records, names and stats removed. Active keys untouched. <b>Irreversible.</b>",
      fetchImpl, { inline_keyboard: [[
        btn(`✅ Yes, delete ${n}`, "adm:cleanupok", "success"), btn("❌ Cancel", "adm:settings")]] });
  }
  if (c === "adm:cleanupok") {
    const r = await deleteDeadIssuances(env, fetchImpl);
    return reply( r.ok
      ? `🗑 Deleted ${r.deleted} terminated/expired record(s) completely` +
        `${r.failed ? ` (${r.failed} failed — retry)` : ""}. Active keys untouched.`
      : "⚠️ Cleanup failed (registry unavailable).", fetchImpl,
      { inline_keyboard: [[btn("🧾 My Keys", "adm:list"), btn("⚙️ Settings", "adm:settings")],
        [btn("‹ Admin", "adm:home"), btn("🏠 Home", "menu")]] });
  }
  if (c === "/terminate") {
    const r = await terminateIssuance(env, arg, fetchImpl);
    return reply( r.ok
      ? `🛑 Terminated <code>${escapeHtml(arg)}</code>${r.already ? " (already)" : ""} — ` +
        `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only"}; user banned from reissue.\n${TERMINATE_NOTE}`
      : `⚠️ Terminate failed: ${r.reason}. Usage: <code>/terminate &lt;name|id&gt;</code> (e.g. MYWG01AA)`);
  }
  if (c === "/terminateall" || c === "adm:termall") {
    if (arg !== "yes" && c === "/terminateall") {
      return reply(
        `🛑 Terminate ALL issuances + ban all their users?\n${TERMINATE_NOTE}\nSend <code>/terminateall yes</code> to confirm.`);
    }
    const r = await terminateAll(env, fetchImpl);
    return reply( r.ok
      ? `🛑 Terminated ${r.terminated} issuance(s); users banned from reissue.\n${TERMINATE_NOTE}`
      : "⚠️ Terminate-all failed (registry unavailable).");
  }
  if (c === "/setexpiry") {
    const days = Number(arg);
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      return reply(
        "Usage: <code>/setexpiry &lt;days&gt;</code> (0 = never, applies to new issuances)");
    }
    const ok = await setExpiryDays(env, days, fetchImpl);
    return reply( ok
      ? `⏳ Expiry for new issuances: <b>${days === 0 ? "never" : days + " day(s)"}</b>.` +
        (encryptionConfigured(env) ? "" :
          "\n⚠️ REGISTRY_ENCRYPTION_KEY unset in Vercel — real expiry INACTIVE until set (32-byte base64) + redeploy.")
      : "⚠️ Set expiry failed.");
  }
  if (c === "/toggle") {
    const svc = String(arg || "").toLowerCase();
    const on = String(arg2 || "").toLowerCase() === "on";
    if (!SERVICES.includes(svc) || !["on", "off"].includes(String(arg2 || "").toLowerCase())) {
      return reply(
        "Usage: <code>/toggle global|cfwg|mywg|freeport on|off</code>");
    }
    const ok = await setService(env, svc, on, fetchImpl);
    return reply( ok ? `🔀 ${svc} → <b>${on ? "on" : "off"}</b>` : "⚠️ Toggle failed.");
  }
  if (c === "adm:reset" || c === "/resetlimits") {
    const ok = await resetLimits(env, fetchImpl);
    return reply( ok ? "♻️ Rate-limit counters reset." : "⚠️ Reset failed.");
  }
  if (c === "adm:unban" || c === "/unbanall") {
    const ok = await unbanAll(env, fetchImpl);
    return reply( ok ? "🔓 All bans cleared." : "⚠️ Unban failed.");
  }
  if (c === "/keys" && arg) { // search one by name/id
    const item = await getIssuance(env, arg, fetchImpl);
    if (!item) return reply(
      `⚠️ <code>${escapeHtml(arg)}</code> not found.`, fetchImpl,
      { inline_keyboard: [backToKeys] });
    return reply(
      `<b>ℹ️ ${issuanceLabel(item)}</b>\n\n` +
      `Type      ${escapeHtml(item.type)}\n` +
      `Status    ${item.status === "active" ? "🟢 active" : "⚪ terminated"}\n` +
      `Issued    ${issTime(item.ts)}\nExpiry    ${expiryText(item)}\n` +
      `Endpoint  <code>${escapeHtml(item.endpoint || "-")}</code>\n\n` + TERMINATE_NOTE, fetchImpl,
      { inline_keyboard: [issDetailButtons(item), ...issControlRows(item), issDeleteRow(item), [btn("✏️ Edit endpoint", `adm:editend:${item.id}`)], backToKeys] });
  }
  const listCb = c.match(/^adm:list(?::(\d+))?$/);
  if (listCb || c === "/keys") {
    const page = Math.max(0, Number(listCb?.[1] || 0));
    const PAGE = 5;
    const fetched = await listRecent(env, fetchImpl, PAGE + 1, page * PAGE);
    if (!fetched) return reply( "⚠️ Registry unavailable.");
    if (!fetched.length && page === 0) return reply(
      "<b>🧾 My Keys</b>\n\nNo keys yet. Generate one from Home.", fetchImpl,
      { inline_keyboard: [[btn("🏠 Home", "menu")]] });
    if (!fetched.length) return reply(
      "<b>🧾 My Keys</b>\n\nNo more keys.", fetchImpl,
      { inline_keyboard: [[btn("‹ Previous", `adm:list:${page - 1}`), btn("🛠 Admin", "adm:home")]] });
    const rows = fetched.slice(0, PAGE);
    const nav = [];
    if (page > 0) nav.push(btn("‹ Previous", `adm:list:${page - 1}`));
    if (fetched.length > PAGE) nav.push(btn("Next ›", `adm:list:${page + 1}`));
    return reply(
      `<b>🧾 My Keys</b> · page ${page + 1}\n\n${rows.map(issLine).join("\n\n")}`,
      fetchImpl, { inline_keyboard: [...rows.map(issButtons),
        ...(nav.length ? [nav] : []), [btn("🛠 Admin", "adm:home"), btn("🏠 Home", "menu")]] });
  }
  // ---- Phone probe intake (copy-paste fallback / sendData) ----
  if (c === "/phoneprobe" || String(payload).trim().startsWith("{")) {
    let data = null;
    try { data = JSON.parse(String(payload).slice(String(payload).indexOf("{"))); } catch {}
    const v = validateProbePayload(data);
    if (!v.ok) return reply(`⚠️ Phone probe rejected: ${escapeHtml(v.error)}.`);
    const stored = await storePhoneProbe(env, v.record, fetchImpl);
    return reply(stored
      ? `📱 <b>Phone probe saved.</b>\nPhone best: <code>${escapeHtml(v.record.best || "none reachable — fallback engage:2408")}</code>\nPick <b>📱 Phone best</b> in Server editor to use it for new keys.`
      : "⚠️ Registry unavailable — probe not saved.",
      { inline_keyboard: [[btn("📱 Use Phone best", "adm:srv:mode:phonebest", "success"),
        btn("🖥 Server editor", "adm:server")], [btn("🏠 Home", "menu")]] });
  }
  // ---- Own edge scanner (no freeport dependency) ----
  if (c === "adm:scanedges" || c === "/scanedges") {
    const scan = await scanAndStore(env, { fetchImpl });
    const top = scan.results.slice(0, 10).map((r, i) =>
      `${i + 1}. <code>${escapeHtml(r.host)}:${r.port}</code> ${r.kind === "masque" ? "MASQUE " : ""}` +
      (Number.isFinite(r.latencyMs) ? `<b>${r.latencyMs}ms</b>` : "unreachable")).join("\n");
    return reply("<b>🔍 Edge scan</b> (from Vercel, TCP 443)\n\n" + top +
      `\n\n🏆 My best: <code>${escapeHtml(scan.best || "none — fallback engage:2408")}</code>` +
      "\n<i>TCP latency is a proxy signal; UDP WG handshake can't be probed " +
      "serverless, and this isn't your ISP path. Pick 🏆 My best edge in " +
      "Server editor to use it; default stays fixed engage.</i>",
      { inline_keyboard: [
        [btn("🏆 Use My best edge", "adm:srv:mode:mybest", "success"),
         btn("🔍 Rescan", "adm:scanedges")],
        [btn("🖥 Server editor", "adm:server"), btn("🏠 Home", "menu")]] });
  }
  // ---- Server editor (admin full edit) ----
  if (c === "adm:server" || c === "/server" || c.startsWith("adm:srv:")) {
    if (c === "adm:srv:cancel") {
      await clearPendingEdit(env, userId, fetchImpl);
    } else if (c.startsWith("adm:srv:mode:")) {
      const r = await setServerSetting(env, "endpointMode", c.slice(13), fetchImpl);
      if (!r.ok) return reply(`⚠️ ${escapeHtml(r.error)}`);
    } else if (c === "adm:srv:allowed") {
      const sv0 = await getServerSettings(env, fetchImpl);
      await setServerSetting(env, "allowedIps", sv0.allowedIps === "v4" ? "v4v6" : "v4", fetchImpl);
    } else if (c === "adm:srv:scanner") {
      const sv0 = await getServerSettings(env, fetchImpl);
      await setServerSetting(env, "scanner", sv0.scanner ? "off" : "on", fetchImpl);
    } else if (c === "adm:srv:vhttp") {
      const sv0 = await getServerSettings(env, fetchImpl);
      const next = { auto: "h3", h3: "h2", h2: "auto" }[sv0.vhttp] || "auto";
      await setServerSetting(env, "vhttp", next, fetchImpl);
    } else if (c === "adm:srv:reset") {
      await resetServerSettings(env, fetchImpl);
      await clearPendingEdit(env, userId, fetchImpl);
    } else if (c.startsWith("adm:srv:edit:")) {
      const field = c.slice(13);
      const meta = SERVER_FIELDS[field];
      if (!meta) return reply("⚠️ Unknown field.");
      await setPendingEdit(env, userId, field, fetchImpl);
      const sv0 = await getServerSettings(env, fetchImpl);
      return reply(`<b>✏️ ${meta[0]}</b>\nCurrent: <code>${escapeHtml(sv0[field] ?? "off")}</code>\n` +
        `Send the new value as your next message.\n<i>${meta[1]}</i>`,
        { inline_keyboard: [[btn("❌ Cancel", "adm:srv:cancel", "danger")]] });
    }
    const sv = await getServerSettings(env, fetchImpl);
    const view = serverEditorMessage(sv, await getEdgeScan(env, fetchImpl), await getPhoneProbe(env, fetchImpl));
    return reply(view.text, view.reply_markup);
  }
  const editEnd = c.match(/^adm:editend:([0-9a-f]{8})$/);
  if (editEnd) {
    const item = await getIssuance(env, editEnd[1], fetchImpl);
    if (!item) return reply("⚠️ Key not found.", { inline_keyboard: [backToKeys] });
    await setPendingEdit(env, userId, `endpoint:${item.id}`, fetchImpl);
    return reply(`<b>✏️ Edit endpoint — ${issuanceLabel(item)}</b>\n` +
      `Current: <code>${escapeHtml(item.endpoint || "-")}</code>\n` +
      "Send new <code>host:port</code> as your next message.\n" +
      "<i>Registry only: the delivered conf can't change — regenerate for a conf with the new endpoint.</i>",
      { inline_keyboard: [[btn("❌ Cancel", "adm:srv:cancel", "danger")]] });
  }
  const st = await adminStats(env, fetchImpl);
  if (!st) return reply( "⚠️ Registry unavailable.");
  const warn = st.encryptionConfigured ? "" :
    "\n⚠️ <i>Encryption key unset — real expiry inactive.</i>";
  if (c === "adm:settings" || togCb || setExpCb) {
    const svcLine = SERVICES.map((k) => `${k} ${st.services[k] === "on" ? "🟢" : "🔴"}`).join(" · ");
    return reply(
      "<b>⚙️ Settings</b>\n\n" +
      `<b>Services</b>\n${svcLine}\n<i>Toggles block non-admins only; you bypass them.</i>\n\n` +
      `<b>Default expiry</b>\n${st.expiryDays === 0 ? "never" : st.expiryDays + " day(s)"} for new keys${warn}\n\n` +
      `<b>Limits</b>\n${GLOBAL_PER_HOUR}/hour · ${USER_PER_DAY}/day · 60s cooldown\n<i>Admin unlimited.</i>`,
      fetchImpl, settingsKeyboard(st));
  }
  if (c === "adm:stats") {
    return reply(
      "<b>📊 Stats</b>\n\n" +
      `Today       <b>${st.today}</b>\nTotal       <b>${st.total}</b>\n` +
      `Active      <b>${st.active}</b>\nTerminated  <b>${st.terminated}</b>\n` +
      `Expired     <b>${st.expired}</b> · ≤7d <b>${st.expiringSoon}</b>\n` +
      `Banned      <b>${st.banned}</b>\nThis hour   <b>${st.regsThisHour}</b>/${GLOBAL_PER_HOUR}\n\n` +
      `<i>Names: CFWG ${st.nameSeq?.CFWG ?? 0} · MYWG ${st.nameSeq?.MYWG ?? 0} (e.g. MYWG01AA)</i>`,
      fetchImpl, { inline_keyboard: [
        [btn("🧾 My Keys", "adm:list"), btn("⚙️ Settings", "adm:settings")],
        [btn("‹ Admin", "adm:home"), btn("🏠 Home", "menu")]] });
  }
  // /admin + adm:home — panel home, summary only
  return reply(
    "<b>🛠 Admin panel</b>\n\n" +
    `Active keys <b>${st.active}</b> · today <b>${st.today}</b> · expiring ≤7d <b>${st.expiringSoon}</b>${warn}`,
    fetchImpl, adminMenu());
}

const toastFor = (payload) => {
  const c = String(payload || "");
  if (c === "cfwg" || c === "mywg") return "⏳ Generating…";
  if (c === "adm:scanedges") return "🔍 Scanning edges…";
  if (c.includes(":tog:") || c.startsWith("adm:srv:")) return "✓ Updated";
  if (c.includes("termok")) return "🛑 Terminated";
  if (c.includes("delok")) return "🗑 Deleted";
  if (c.includes("expok")) return "🚫 Expired";
  if (c.includes(":lim:") || c.includes(":unlim") || c.includes(":ext")) return "✓ Limit updated";
  if (c.includes(":ban:") || c.includes(":uban:")) return "✓ Updated";
  return "";
};
/** Handle one Telegram update. Returns true if a reply was sent. */
export async function handleUpdate(update, env, fetchImpl = fetch) {
  const cb = update?.callback_query;
  const msg = update?.message;
  const chatId = cb?.message?.chat?.id ?? msg?.chat?.id;
  if (!chatId) return false;
  // Private bot: usable ONLY by ADMIN_IDS. Non-admins (and everyone if
  // ADMIN_IDS unset — fail-closed) get silent ignore: no reply, no
  // callback answer, no hint the bot is alive. Covers commands,
  // buttons/callbacks, /myid and any Mini App data message.
  const senderId = msg?.from?.id ?? cb?.from?.id;
  if (!isAdmin(senderId, env)) return false;

  let payload;
  const ui = cb?.message?.message_id ? { messageId: cb.message.message_id } : null;
  if (cb) {
    payload = cb.data || "";
    await tg(env, "answerCallbackQuery",
      { callback_query_id: cb.id, text: toastFor(payload) }, fetchImpl);
  } else if (typeof msg?.web_app_data?.data === "string") {
    payload = msg.web_app_data.data; // Mini App sendData (phone probe)
  } else if (typeof msg?.text === "string") {
    payload = msg.text;
  } else {
    return false; // ignore photos/stickers/etc.
  }

  // Pending editor text input (admin-only gate above): next plain
  // message is the value; /cancel aborts; other commands pass through.
  if (!cb && !payload.trim().startsWith("/")) {
    const pending = await getPendingEdit(env, senderId, fetchImpl).catch(() => null);
    if (pending) {
      await clearPendingEdit(env, senderId, fetchImpl);
      const value = payload.trim();
      if (pending.startsWith("endpoint:")) {
        const r = await setIssuanceEndpoint(env, pending.slice(9), value, fetchImpl);
        return adminReply(env, chatId, r.ok
          ? `✓ <b>${issuanceLabel(r.item)}</b> endpoint → <code>${escapeHtml(r.endpoint)}</code>\n<i>Registry only — regenerate for a conf using it.</i>`
          : `⚠️ Invalid endpoint: ${escapeHtml(r.error)}. Try again from the key detail.`,
          fetchImpl, { inline_keyboard: [backToKeys] });
      }
      const r = await setServerSetting(env, pending, value, fetchImpl);
      if (!r.ok) {
        await setPendingEdit(env, senderId, pending, fetchImpl); // retry
        return adminReply(env, chatId,
          `⚠️ Invalid value: ${escapeHtml(r.error)}. Send again, or /cancel.`,
          fetchImpl, { inline_keyboard: [[btn("❌ Cancel", "adm:srv:cancel", "danger")]] });
      }
      const view = serverEditorMessage(await getServerSettings(env, fetchImpl));
      return adminReply(env, chatId, `✓ Saved.\n\n${view.text}`, fetchImpl, view.reply_markup);
    }
  }
  if (!cb && payload.trim().toLowerCase() === "/cancel") {
    await clearPendingEdit(env, senderId, fetchImpl);
    return sendText(env, chatId, "❌ Edit cancelled.", fetchImpl);
  }

  await maybeSweepExpired(env, fetchImpl).catch(() => null);
  const cmd = String(payload).trim().startsWith("{") ? "/phoneprobe"
    : String(payload).trim().split(/\s+/, 1)[0].toLowerCase().replace(/@\w+$/, "");
  const loading = async (label) => { if (ui) await tg(env, "editMessageText",
    { chat_id: chatId, message_id: ui.messageId, text: `⏳ <b>${label}</b>\nGenerating fresh key…`,
      parse_mode: "HTML" }, fetchImpl).catch(() => null); };
  const doneLoading = async (label, ok) => { if (ui) await tg(env, "editMessageText",
    { chat_id: chatId, message_id: ui.messageId,
      text: ok ? `✅ <b>${label}</b> ready — see below.` : `⚠️ <b>${label}</b> failed — try again.`,
      parse_mode: "HTML", reply_markup: mainMenu() }, fetchImpl).catch(() => null); };
  if (cmd === "/mywg" || cmd === "/usque" || cmd === "/masque" || cmd === "mywg" || cmd === "usque") {
    await loading("MYWG");
    const ok = await handleUsque({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl);
    await doneLoading("MYWG", ok);
    return ok;
  }
  if (cmd === "/cfwg" || cmd === "/wgcf" || cmd === "cfwg" || cmd === "wgcf") {
    await loading("CFWG");
    const ok = await handleWgcf({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl);
    await doneLoading("CFWG", ok);
    return ok;
  }

  const who = { chatId, userId: msg?.from?.id ?? cb?.from?.id };
  if (cmd === "/myid") {
    const sent = await tg(env, "sendMessage", { chat_id: chatId,
      text: `Your Telegram user ID: <code>${who.userId ?? "unknown"}</code>`,
      parse_mode: "HTML" }, fetchImpl);
    return sent?.ok === true;
  }
  if (["/admin", "/terminate", "/terminateall", "/toggle", "/setexpiry", "/limit", "/unlimit", "/resetlimits",
       "/unbanall", "/keys", "/delete", "/server", "/scanedges", "/phoneprobe"].includes(cmd) || cmd.startsWith("adm:")) {
    const handled = await handleAdmin(who, env, fetchImpl, payload, ui);
    if (handled !== null) return handled;
    // non-admin: fall through to generic reply, no hint
  }
  const reply = await route(payload, fetchImpl);
  if (ui) {
    const edited = await tg(env, "editMessageText", {
      chat_id: chatId, message_id: ui.messageId, text: reply.text,
      parse_mode: "HTML", disable_web_page_preview: true,
      reply_markup: reply.reply_markup,
    }, fetchImpl);
    if (edited?.ok === true || /not modified/i.test(edited?.description || "")) return true;
  }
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
