// MySub Telegram bot — subscription links published by ath1t/mysub, plus
// MYWG + FPWG in ONE tab/link (Thio 2026-12-31): generate both
// together, 1 personal subscription link serving Hiddify multi-
// profile MASQUE paste (MYWGxx + FPWGxx) + Shadowrocket 2 wg://
// lines (?format=sr). MYWG default endpoints, FPWG phone-probe/
// Freeport edges.
// Never proxies traffic.

import { generateUsqueAccount, buildHiddifyPaste } from "./usque.js";
import { fetchFreeportMasqueEdges, fetchFreeportWgEdge } from "./freeport.js";
import { generateWgAccount, buildShadowrocketLink, WG_FALLBACK_ENDPOINT } from "./wgcf.js";
import { PROBE_URL, getPhoneEdges } from "./probe.js";
import { checkDurableLimit, checkCooldown, claimMonthly, releaseMonthly, GLOBAL_PER_HOUR, USER_PER_DAY } from "./ratelimit.js";
import { isAdmin, recordIssuance, generationGate, adminStats, listRecent,
  getIssuance, setUserBan, terminateIssuance, terminateAll, setService,
  resetLimits, unbanAll, registryConfigured, SERVICES, deleteCloudflareDevice,
  setExpiryDays, encryptionConfigured, maybeSweepExpired,
  setIssuanceLimit, extendIssuance, allocateIssuanceName, issuanceLabel,
  deleteIssuance, countDeadIssuances, deleteDeadIssuances,
  ISSUANCE_NAME_RE, getServerSettings, setServerSetting,
  resetServerSettings, setPendingEdit, getPendingEdit, clearPendingEdit,
  setIssuanceEndpoint, attachCopyBlocks, getCopyBlocks, createSubscription, getSubscriptionLink,
  getTabMessage, setTabMessage, getCopyMessage, setCopyMessage, clearCopyMessage,
  listUserIssuances, listIssuancesByOwner, issuanceOwnerKind,
  userHash, parseAdminIds } from "./admin.js";

const serverForGeneration = (env, fetchImpl) => getServerSettings(env, fetchImpl);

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

// Semantic button colors (Bot API 9.4 `style`: primary=blue main
// action, success=green confirm/positive, danger=red destructive;
// older clients show default). ui_ux_pro_max/hallmark: semantic
// tokens, one meaning per color, not confetti — navigation stays
// unstyled. tg() retries without style if the API rejects it.
const btn = (text, callback_data, style) =>
  ({ text, callback_data, ...(style ? { style } : {}) });
const urlBtn = (text, url, style) =>
  ({ text, url, ...(style ? { style } : {}) });
const webAppBtn = (text, url, style) =>
  ({ text, web_app: { url }, ...(style ? { style } : {}) });

// Animated buttons, Telegram-native edition: inline buttons cannot
// run CSS/JS animation, so motion = state changes the client renders
// live — colored `style` swaps, label changes (⏳ -> ✅/⚠️), ASCII
// progress frames edited in place at real generation milestones,
// and callback toasts. Frames are milestone-driven (never a fake
// timer) and throttled in handleUpdate, so edits stay rate-limit
// safe. Custom-emoji button icons need icon_custom_emoji_id values
// from a Premium emoji pack the bot owns — none configured, so the
// emoji in the label carries the icon role.
export function progressBar(pct) {
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const filled = Math.round(p / 10);
  return "█".repeat(filled) + "░".repeat(10 - filled) + ` ${p}%`;
}
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export function generationFrame(label, pct, stage, spin = 0) {
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if (p >= 100) return {
    text: `✅ <b>${label}</b> ready — see below.\n<code>${progressBar(100)}</code>`,
    reply_markup: { inline_keyboard: [
      [btn(`✅ ${label} ready`, "noop", "success"),
       btn("🔄 Generate again", "fpwg-now", "primary")],
      [btn("🧾 My Keys", "adm:list"), btn("🏠 Home", "menu")],
    ] },
  };
  return {
    text: `${SPIN[spin % SPIN.length]} <b>${label}</b> — ${stage}\n` +
      `<code>${progressBar(p)}</code>`,
    reply_markup: { inline_keyboard: [
      [btn(`⏳ Generating ${label}… ${p}%`, "noop", "primary")],
      [btn(progressBar(p), "noop")],
    ] },
  };
}
export function generationFailedFrame(label) {
  return {
    text: `⚠️ <b>${label}</b> failed — try again.`,
    reply_markup: { inline_keyboard: [
      [btn(`⚠️ ${label} failed`, "noop", "danger"),
       btn("🔄 Retry", "fpwg-now", "primary")],
      [btn("🏠 Home", "menu")],
    ] },
  };
}

// UX (ui_ux_pro_max: progressive disclosure, <=5 primary actions,
// predictable back nav; hallmark: subtraction, no decorative clutter).
// Home = the 4 things Thio actually does. Everything else lives one
// level down in "More". Max 2 buttons per row, everywhere.
export function mainMenu(admin = true) {
  // Separate keyboards by role (Thio 2026-12-31): admin sees admin
  // buttons; non-admin sees only non-admin user buttons — generate
  // key (1/month), subscriptions, own My Keys. No Admin button at
  // all for non-admins (stale admin callbacks still warn only).
  // FPWG is a plain callback here, NOT web_app: Telegram rejects
  // web_app inline buttons outside private chats (and some clients),
  // which kills the WHOLE keyboard — non-admins saw no buttons.
  // Callback opens the FPWG offer (probe Mini App + generate now).
  if (!admin) return { inline_keyboard: [
    [btn("🚀 Generate MYWG + FPWG", "fpwg", "primary")],
    [btn("🔗 Subscriptions", "sub"), btn("🧾 My Keys", "adm:list")],
  ] };
  return { inline_keyboard: [
    [webAppBtn("🚀 Generate MYWG + FPWG", PROBE_URL, "primary")],
    [btn("🧾 My Keys", "adm:list"), btn("🛠 Admin", "adm:home")],
    [btn("⋯ More", "more")],
  ] };
}
export function moreMenu() {
  return { inline_keyboard: [
    [webAppBtn("📱 Mini App", MINI_APP_URL), urlBtn("🌐 Website", SITE_URL)],
    [btn("🔗 Subscriptions", "sub"), btn("🌍 By country", "country")],
    [btn("📊 Node stats", "stats"), btn("❓ Help", "help")],
    [btn("‹ Back", "menu")],
  ] };
}
const backRow = (to = "menu", label = "‹ Back") => [btn(label, to), btn("🏠 Home", "menu")];

function linkMessage(title, path, note = "", admin = true) {
  const { main, mirror } = linksFor(path);
  return {
    text:
      `<b>${title}</b>\n\nMain (tap to copy):\n<code>${main}</code>\n\n` +
      `Mirror:\n<code>${mirror}</code>` +
      (note ? `\n\n${note}` : ""),
    reply_markup: {
      inline_keyboard: [
        [urlBtn("Open main", main), urlBtn("Open mirror", mirror)],
        admin ? backRow("more") : [btn("🏠 Home", "menu")],
      ],
    },
  };
}

export function subscriptionMessage(admin = true) {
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
    reply_markup: { inline_keyboard: [[btn("🌍 By country", "country")],
      admin ? backRow("more") : [btn("🏠 Home", "menu")]] },
  };
}

export function countryMenu(admin = true) {
  const rows = [];
  for (let i = 0; i < POPULAR_COUNTRIES.length; i += 2) {
    rows.push(POPULAR_COUNTRIES.slice(i, i + 2).map(([cc, label]) => btn(label, `cc:${cc}`)));
  }
  rows.push(admin ? backRow("more") : [btn("🏠 Home", "menu")]);
  return {
    text:
      "<b>🌍 By country</b>\n\nPick one, or send <code>/country SG</code> (any 2-letter code).\n" +
      "<i>Country = GeoIP of the node ingress IP, not a guaranteed exit.</i>",
    reply_markup: { inline_keyboard: rows },
  };
}

export function countryMessage(ccRaw, admin = true) {
  const cc = String(ccRaw || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) {
    return {
      text: "Send a 2-letter country code, e.g. <code>/country SG</code>.",
      reply_markup: { inline_keyboard: [[btn("🌍 Country list", "country")],
        admin ? backRow("more") : [btn("🏠 Home", "menu")]] },
    };
  }
  return linkMessage(`${flag(cc)} ${cc} subscription`, `country/${cc}.txt`,
    "<i>Empty file = no nodes for that country right now; try Top 100.</i>", admin);
}

export function helpMessage(admin = true) {
  return {
    text:
      "<b>Help</b>\n\n" +
      "<b>1 · Generate</b>\n" +
      "/mywg or /fpwg — MYWG + FPWG together, 1 subscription link\n" +
      "(Hiddify: 2 MASQUE profiles · Shadowrocket: 2 wg lines)\n\n" +
      "<b>2 · Import</b>\n" +
      "Copy link → Hiddify → Add profile → URL. Shadowrocket: same link + ?format=sr. Name auto-set, auto-updates.\n\n" +
      "<b>3 · Manage</b>\n" +
      (admin ? "/keys — re-copy, limit, terminate or delete\n" +
      "/admin — stats, settings, server\n"
             : "/keys — your keys, re-copy\n" +
      "Free limit: 1 combined key per month.\n") +
      (admin ? "<b>Links</b>  /sub · /country SG · /stats\n"
             : "<b>Links</b>  /sub · /country SG\n") +
      "<i>Treat every key like a password.</i>",
    reply_markup: { inline_keyboard: [admin ? backRow("more") : [btn("🏠 Home", "menu")]] },
  };
}

export function startMessage(admin = true) {
  return {
    text: "<b>MySub</b>\nMASQUE + Freeport keys for Hiddify & Shadowrocket.\n\n<i>MYWG + FPWG: 1 link, 1 tab" +
      (admin ? "</i>" : " · 1 key/month</i>"),
    reply_markup: mainMenu(admin),
  };
}

export function fpwgOfferMessage() {
  return {
    text: "<b>🚀 MYWG + FPWG</b>\nOne link, both profiles. Probe edges from your phone first (~20s, 56 edges ×3 rounds) for FPWG.\n<i>Skipped/failed probe = Freeport edges.</i>",
    reply_markup: { inline_keyboard: [
      [webAppBtn("📱 Probe + generate", PROBE_URL, "primary")],
      [btn("⚡ Generate now (Freeport)", "fpwg-now", "primary")],
      backRow(),
    ] },
  };
}
export function moreMessage() {
  return { text: "<b>More</b>\nSubscriptions, country lists and node stats.", reply_markup: moreMenu() };
}

export async function statsMessage(fetchImpl = fetch) {
  let manifest = null;
  for (const base of [RAW_BASE, MIRROR_BASE]) {
    try {
      const res = await fetchImpl(`${base}/sub/manifest.json`, { signal: AbortSignal.timeout(8000) });
      if (res.ok) { manifest = await res.json(); break; }
    } catch { /* try mirror */ }
  }
  const countOf = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0
    ? Math.floor(v) : null;
  if (!manifest || countOf(manifest.count) === null) {
    return {
      text: "<b>📊 Node stats</b>\nUnavailable right now — links still work.",
      reply_markup: { inline_keyboard: [backRow("more")] },
    };
  }
  return {
    text:
      "<b>📊 Node stats</b>\n\n" +
      `Total nodes   <b>${countOf(manifest.count).toLocaleString("en-US")}</b>\n` +
      `Top-latency   <b>${countOf(manifest.top)?.toLocaleString("en-US") ?? "—"}</b>\n\n` +
      "<i>Lists refresh automatically.</i>",
    reply_markup: { inline_keyboard: [[btn("🔗 Subscriptions", "sub")], backRow("more")] },
  };
}

/** Route a command/callback payload to a reply. Pure except stats fetch. */
export async function route(payload, fetchImpl = fetch, admin = true) {
  const [cmd, arg] = String(payload || "").trim().split(/\s+/, 2);
  const c = cmd.toLowerCase().replace(/@\w+$/, "");
  if (!admin && (c === "more" || c === "stats" || c === "/stats" || c === "/app"))
    return { text: "Only admin has access", reply_markup: mainMenu(false) };
  if (c === "/start" || c === "menu" || c === "/app") return startMessage(admin);
  if (c === "more") return moreMessage();
  if (c === "/help" || c === "help") return helpMessage(admin);
  if (c === "/sub" || c === "/subscription" || c === "sub") return subscriptionMessage(admin);
  if (c === "/country" || c === "country") return arg ? countryMessage(arg, admin) : countryMenu(admin);
  if (c.startsWith("cc:")) return countryMessage(c.slice(3), admin);
  if (c === "/cfwg" || c === "/wgcf" || c === "cfwg" || c === "wgcf") return {
    text: "CFWG was removed — use 🚀 Generate MYWG + FPWG (/mywg): 1 subscription link.",
    reply_markup: mainMenu(admin),
  };
  if (c === "/fpwg" || c === "fpwg") return {
    text: "🛰 Send /fpwg in a private chat to generate.",
    reply_markup: mainMenu(admin),
  };
  if (c === "/mywg" || c === "/usque" || c === "/masque" || c === "mywg" || c === "usque") return {
    text: "🚀 Send /mywg in a private chat to generate.",
    reply_markup: mainMenu(admin),
  };
  if (c === "/stats" || c === "stats") return statsMessage(fetchImpl);
  return {
    text: "Pick an option below.",
    reply_markup: mainMenu(admin),
  };
}

export function stripButtonStyles(markup) {
  if (!markup?.inline_keyboard) return markup;
  return { inline_keyboard: markup.inline_keyboard.map((row) =>
    row.map(({ style, ...b }) => b)) };
}
const hasButtonStyles = (markup) => Boolean(markup?.inline_keyboard
  ?.some((row) => row.some((b) => b.style)));
// Last-resort markup: web_app buttons -> plain url buttons (renders
// in every chat type/client). Used only if Telegram rejects the
// original keyboard, so buttons never vanish entirely.
export function downgradeWebAppButtons(markup) {
  if (!markup?.inline_keyboard) return markup;
  return { inline_keyboard: markup.inline_keyboard.map((row) =>
    row.map(({ web_app, style, ...b }) =>
      web_app?.url ? { ...b, url: web_app.url } : b)) };
}
const hasWebAppButtons = (markup) => Boolean(markup?.inline_keyboard
  ?.some((row) => row.some((b) => b.web_app)));

async function tg(env, method, body, fetchImpl) {
  const call = (b) => fetchImpl(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(b),
    signal: AbortSignal.timeout(10000),
  }).then((res) => res.json().catch(() => ({ ok: false })));
  let out = await call(body).catch(() => ({ ok: false }));
  // Graceful fallbacks (rejected = nothing sent, safe retry):
  // 1) styled buttons rejected -> resend unstyled;
  // 2) still rejected + web_app buttons -> downgrade to url buttons.
  // Buttons must never vanish because one button type was refused.
  if (out?.ok !== true && hasButtonStyles(body?.reply_markup)) {
    out = await call({ ...body, reply_markup: stripButtonStyles(body.reply_markup) })
      .catch(() => ({ ok: false }));
    if (out?.ok === true) return out;
  }
  if (out?.ok !== true && hasWebAppButtons(body?.reply_markup)) {
    return call({ ...body, reply_markup: downgradeWebAppButtons(body.reply_markup) })
      .catch(() => ({ ok: false }));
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

/** One-tab interactive UI (Thio 2026-12-31): every screen edits the
 * SAME message. Callback taps carry its id; text commands reuse the
 * stored tab id (Redis), sending only when no tab exists / edit fails
 * (deleted). The copy block is the sole separate message (tap-copy),
 * with a button back to the tab. */
export async function renderTab(env, chatId, text, markup, fetchImpl, ui = null) {
  const edit = async (messageId) => {
    const edited = await tg(env, "editMessageText", { chat_id: chatId,
      message_id: messageId, text, parse_mode: "HTML",
      disable_web_page_preview: true, reply_markup: markup }, fetchImpl)
      .catch(() => ({ ok: false }));
    return edited?.ok === true || /not modified/i.test(edited?.description || "");
  };
  const known = ui?.messageId || await getTabMessage(env, chatId, fetchImpl).catch(() => null);
  // ui.fresh (text commands): the stored tab may sit far above the
  // current scroll position — editing it looks like "bot not
  // working" (and identical /start text is a not-modified no-op).
  // Send a fresh tab at the bottom, delete the old one: still one tab.
  if (!ui?.fresh && known && await edit(known)) {
    if (!ui?.messageId) await setTabMessage(env, chatId, known, fetchImpl).catch(() => null);
    return { ok: true, messageId: known };
  }
  const sent = await tg(env, "sendMessage", { chat_id: chatId, text,
    parse_mode: "HTML", disable_web_page_preview: true,
    reply_markup: markup }, fetchImpl).catch(() => ({ ok: false }));
  const messageId = sent?.result?.message_id;
  if (sent?.ok === true && Number.isInteger(messageId)) {
    await setTabMessage(env, chatId, messageId, fetchImpl).catch(() => null);
    if (known && known !== messageId)
      await tg(env, "deleteMessage", { chat_id: chatId, message_id: known },
        fetchImpl).catch(() => null);
  }
  return { ok: sent?.ok === true, messageId: messageId ?? known ?? null };
}

/** Both copy blocks in ONE message/tab (Thio 2026-12-31): single
 * message, two <pre> blocks labelled 1/2 2/2, Back to tab button.
 * Previous copy message deleted — main tab + 1 copy message only. */
async function sendCodeBlocks(env, chatId, entries, fetchImpl, tabMessageId = null, extraRow = null) {
  const back = tabMessageId
    ? btn("‹ Back to tab", `tab:${tabMessageId}`)
    : btn("🏠 Home", "menu");
  const oldCopy = await getCopyMessage(env, chatId, fetchImpl).catch(() => null);
  const sent = await tg(env, "sendMessage", {
    chat_id: chatId,
    text: entries.map((e) => codeMessage(e.labelHtml, e.content)).join("\n\n"),
    parse_mode: "HTML", disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [...(extraRow ? [extraRow] : []), [back]] },
  }, fetchImpl).catch(() => ({ ok: false }));
  const messageId = sent?.result?.message_id;
  if (sent?.ok === true && Number.isInteger(messageId)) {
    await setCopyMessage(env, chatId, messageId, fetchImpl).catch(() => null);
    if (oldCopy && oldCopy !== messageId)
      await tg(env, "deleteMessage", { chat_id: chatId, message_id: oldCopy },
        fetchImpl).catch(() => null);
  }
  return sent?.ok === true;
}

async function sendText(env, chatId, text, fetchImpl, ui = null, admin = true) {
  const r = await renderTab(env, chatId, text, mainMenu(admin), fetchImpl, ui);
  return r.ok;
}

export function yangonTime(ts) {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Yangon",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false })
      .format(new Date(ts)).replace(",", "");
  } catch { return new Date(ts).toISOString().slice(0, 16).replace("T", " ") + "Z"; }
}

/** MYWG + FPWG: 2 copyable blocks each (Hiddify MASQUE +
 * Shadowrocket wg://). No files.
 * private chat only. Partial failure: send whichever copy landed
 * plus a clear error note; record once if any copy delivered. */
export async function handleUsque({ chatId, chatType, userId, isBot }, env, fetchImpl = fetch, kind = "combined", opts = {}) {
  const FP = true; // combined: MYWG + FPWG together, one link/tab
  const ui = opts.ui || null;
  // Failure/warning renders IN the tab (retry buttons), animator
  // must not overwrite it with a generic done/failed frame.
  let monthlyClaimed = false;
  const fail = async (text) => {
    if (monthlyClaimed) { monthlyClaimed = false;
      await releaseMonthly(userId, env, fetchImpl).catch(() => null); }
    if (opts.state) { opts.state.failed = true;
      opts.state.reason = String(text).replace(/<[^>]+>/g, "").slice(0, 200); }
    const f = generationFailedFrame("MYWG + FPWG");
    const r = await renderTab(env, chatId, text, f.reply_markup, fetchImpl, ui);
    return false;
  };
  const LABEL = "MYWG + FPWG";
  if (isBot) return false;
  if (chatType !== "private") {
    return fail(
      `🚀 For your security, ${LABEL} configs are only generated in a private chat — ` +
      `the configs contain private keys. DM me /mywg directly.`);
  }
  const admin = isAdmin(userId, env);
  const gate = await generationGate(env, "mywg", userId, fetchImpl);
  if (!admin && !gate.ok) return fail( gate.reason === "banned"
    ? "⛔ Generation is disabled for your account." : gate.reason === "off"
    ? `🛠 ${LABEL} generation is temporarily off. Try again later.`
    : "⏳ Generation is unavailable right now. Please try again later.");
  const wait = admin ? 0 : checkCooldown(userId);
  if (wait > 0) {
    return fail(
      `⏳ Please wait ${wait}s before generating another ${LABEL} config.`);
  }
  const limit = admin ? { ok: true } : await checkDurableLimit(userId, 1, env, fetchImpl);
  if (!limit.ok) {
    return fail( limit.reason === "user"
      ? "⏳ Daily limit reached for your account. Please try again tomorrow."
      : "⏳ Generation is busy right now (global limit). Please try again later.");
  }
  // Non-admin: 1 generation per month (30 days) (MYWG or FPWG). Durable claim,
  // fail-closed; released below if nothing is delivered.
  if (!admin) {
    const monthly = await claimMonthly(userId, env, fetchImpl);
    if (!monthly.ok) {
      return fail( monthly.reason === "monthly"
        ? `⏳ Monthly limit: 1 key per month. Next key: <b>${yangonTime(monthly.nextAt)}</b> (Asia/Yangon).`
        : "⏳ Generation is unavailable right now. Please try again later.");
    }
    monthlyClaimed = true;
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" }, fetchImpl)
    .catch(() => null);
  const progress = async (pct, stage) => {
    try { await opts.onProgress?.(pct, stage); } catch { /* animation only */ }
  };
  await progress(20, "finding fastest edge…");
  const server = await serverForGeneration(env, fetchImpl);
  // FPWG: phone-probe best MASQUE edges first, else Freeport
  // edge-board best MASQUE edges verbatim (unmodified);
  // API down -> default MASQUE fallback.
  let fpEdges = null, edgeSource = "Freeport (unmodified)";
  {
    const phone = opts.phoneEdges ||
      await getPhoneEdges(env, userId, fetchImpl).catch(() => null);
    if (phone?.masque) {
      fpEdges = phone.masque;
      edgeSource = "your phone probe";
    } else {
      fpEdges = await fetchFreeportMasqueEdges(fetchImpl).catch(() => null);
    }
    // fpEdges applied only to FPWG server clone below
  }
  // Shadowrocket WG endpoint: MYWG engage IP; FPWG phone-probe WG
  // edge first, else Freeport WG edge verbatim, else engage IP.
  let wgEndpoint = WG_FALLBACK_ENDPOINT, wgEdgeSource = null;
  {
    const phone = opts.phoneEdges ||
      await getPhoneEdges(env, userId, fetchImpl).catch(() => null);
    const wgEdge = phone?.wg ||
      await fetchFreeportWgEdge(fetchImpl).catch(() => null);
    if (wgEdge) {
      wgEndpoint = `${wgEdge.addr}:${wgEdge.port}`;
      wgEdgeSource = phone?.wg ? "your phone probe" : "Freeport (unmodified)";
    }
  }
  await progress(45, "enrolling devices…");
  // Fresh unique accounts each time: MASQUE (proven on Thio's ISP)
  // + WireGuard for Shadowrocket (may not connect where WG UDP is
  // filtered — added at Thio's request 2026-12-31).
  // Retry each enrollment once: a single Cloudflare hiccup/rate-limit
  // must not fail the whole generation (probe HTTP 502, 2026-12-31).
  const retry1 = async (fn) => (await fn().catch(() => null)) ||
    (await new Promise((r) => setTimeout(r, 800)), fn().catch(() => null));
  const [myMasque, fpMasque, myWg, fpWg] = await Promise.all([
    retry1(() => generateUsqueAccount(fetchImpl)),
    retry1(() => generateUsqueAccount(fetchImpl)),
    retry1(() => generateWgAccount(WG_FALLBACK_ENDPOINT, fetchImpl)),
    retry1(() => generateWgAccount(wgEndpoint, fetchImpl)),
  ]);
  if (!myMasque && !fpMasque && !myWg && !fpWg) {
    return fail(
      `⚠️ ${LABEL} generation failed right now (Cloudflare may be rate-limiting). ` +
      `Please try again in a few minutes.`);
  }
  await progress(70, "building copies…");
  const warn = "<i>⚠️ PRIVATE KEY — do not share.</i>";
  let sentAny = false, sentAll = true;
  const warnings = [];
  const recordFirst = async ({ type, name, account, endpoint, label, copyBlocks }) => {
    if (!registryConfigured(env)) {
      return { ok: true, recorded: false, name, expiryLine: "" };
    }
    const id = await recordIssuance(env,
      { type, name, userId, account, endpoint, copyBlocks }, fetchImpl);
    if (!id) {
      if (account) {
        const deleted = await deleteCloudflareDevice(account, fetchImpl);
        warnings.push(
          `⚠️ <b>${label} NOT delivered:</b> registry recording failed, so the key ` +
          `was withheld and its Cloudflare device ` +
          (deleted ? "was <b>deleted</b>." :
            "<b>could not be deleted</b> (orphan device; its private key was never sent, so it is unusable).") +
          " Check the registry, then regenerate.");
      } else {
        warnings.push(
          `⚠️ <b>${label} NOT delivered:</b> registry recording failed, so the key ` +
          "was withheld. Check the registry, then regenerate.");
      }
      return { ok: false };
    }
    const item = await getIssuance(env, id, fetchImpl).catch(() => null);
    const days = item?.expires_at
      ? Math.max(1, Math.ceil((item.expires_at - Date.now()) / 86_400_000)) : null;
    return { ok: true, recorded: true, id,
      name: item ? issuanceLabel(item) : name,
      expiryLine: days ? ` · ⏳ ${days}d (enforced at next daily sweep)` : "" };
  };
  const discard = async (account, label, why) => {
    const deleted = await deleteCloudflareDevice(account, fetchImpl);
    warnings.push(
      `⚠️ <b>${label} NOT delivered:</b> ${escapeHtml(why)}; its Cloudflare device ` +
      (deleted ? "was <b>deleted</b>." :
        "<b>could not be deleted</b> (orphan device; its private key was never sent, so it is unusable)."));
  };
  const deliveries = []; // {rec, kind, content, name}
  const addMasque = async (acct, type, label, srv, endpointDesc) => {
    if (!acct) { sentAll = false;
      warnings.push(`⚠️ <b>${label} NOT delivered:</b> MASQUE enrollment failed.`); return; }
    const alloc = await allocateIssuanceName(env, type, fetchImpl);
    let paste = null;
    try { paste = buildHiddifyPaste(JSON.parse(acct.config), alloc || label, srv); }
    catch (e) { await discard(acct.account, label, e?.message || "config build failed");
      sentAll = false; return; }
    const rec = await recordFirst({ type, name: alloc, account: acct.account,
      endpoint: endpointDesc, label,
      copyBlocks: [{ kind: "masque", content: paste }] });
    if (!rec.ok) { sentAll = false; return; }
    const name = rec.name && rec.name !== "?" ? rec.name : label;
    if (name !== (alloc || label)) {
      try { paste = buildHiddifyPaste(JSON.parse(acct.config), name, srv); } catch {}
    }
    deliveries.push({ rec, kind: "masque", content: paste, name, label });
  };
  const addWg = async (acct, type, label, endpoint) => {
    if (!acct) { sentAll = false;
      warnings.push(`⚠️ <b>${label} Shadowrocket NOT delivered:</b> WireGuard registration failed.`); return; }
    const alloc = await allocateIssuanceName(env, type, fetchImpl);
    let link = null;
    try { link = buildShadowrocketLink({ ...acct, name: alloc || label }); }
    catch (e) { await discard(acct.account, `${label} Shadowrocket`,
      e?.message || "config build failed"); sentAll = false; return; }
    const rec = await recordFirst({ type, name: alloc, account: acct.account,
      endpoint, label: `${label} Shadowrocket`,
      copyBlocks: [{ kind: "wg", content: link }] });
    if (!rec.ok) { sentAll = false; return; }
    const name = rec.name && rec.name !== "?" ? rec.name : label;
    if (name !== (alloc || label)) {
      try { link = buildShadowrocketLink({ ...acct, name }); } catch {}
    }
    deliveries.push({ rec, kind: "wg", content: link, name, label });
  };
  const myServer = { ...server, freeport: null };
  const fpServer = { ...server, freeport: fpEdges };
  await addMasque(myMasque, "mywg-hiddify", "MYWG", myServer, "masque");
  await addMasque(fpMasque, "fpwg", "FPWG", fpServer,
    fpEdges ? `${edgeSource} ${fpEdges.h3?.addr || ""}:${fpEdges.h3?.port || ""}` : "masque");
  await addWg(myWg, "mywg-shadowrocket", "MYWG", WG_FALLBACK_ENDPOINT);
  await addWg(fpWg, "fpwg-shadowrocket", "FPWG", wgEndpoint);
  // One subscription: Hiddify block = both masque:// lines under one
  // profile-title; SR block = both wg:// lines. Names stay per-node.
  const masqueLines = deliveries.filter((d) => d.kind === "masque")
    .map((d) => d.content.split("\n").filter((l) => l.startsWith("masque://")).join("\n"));
  const wgLines = deliveries.filter((d) => d.kind === "wg").map((d) => d.content.trim());
  const combinedName = deliveries.filter((d) => d.kind === "masque")
    .map((d) => d.name).join("+") || LABEL;
  const finalBlocks = [];
  if (masqueLines.length) finalBlocks.push({ kind: "masque",
    content: `#profile-title: base64:${Buffer.from(combinedName).toString("base64")}\n` +
      masqueLines.join("\n") + "\n" });
  if (wgLines.length) finalBlocks.push({ kind: "wg",
    content: wgLines.join("\n") + "\n" });
  for (const d of deliveries) {
    if (d.rec.recorded && d.rec.id)
      await attachCopyBlocks(env, d.rec.id, finalBlocks, fetchImpl).catch(() => false);
  }
  await progress(90, "sending subscription link…");
  if (deliveries.length) {
    const mainName = combinedName;
    const sub = await createSubscription(env, {
      ids: deliveries.filter((d) => d.rec.recorded && d.rec.id).map((d) => d.rec.id),
      name: mainName, type: "combined", blocks: finalBlocks }, fetchImpl).catch(() => null);
    if (!sub) {
      sentAll = false;
      warnings.push("⚠️ Subscription link couldn't be created — keys recorded in My Keys, 📋 Re-copy there.");
    } else {
      const expiry = deliveries.find((d) => d.rec.expiryLine)?.rec.expiryLine || "";
      const sent = await sendCodeBlocks(env, chatId, [{
        labelHtml: `<b>🔗 ${escapeHtml(mainName)} subscription link</b>${expiry}\n` +
          "MYWG + FPWG in one link. Copy → Hiddify → Add profile → URL (2 profiles, auto-updates).\n" +
          "Shadowrocket: add same link + <code>?format=sr</code> as subscription (2 servers).\n" +
          `<i>FPWG edge by ${edgeSource}.</i>\n` +
          "FPWG not connecting? Tap 📡 Re-probe below for fresh edges.\n" +
          "<i>⚠️ PRIVATE LINK — do not share. Expiry/ban revokes it.</i>",
        content: sub.url }], fetchImpl, ui?.messageId,
        [webAppBtn("📡 FPWG not connecting? Re-probe", PROBE_URL + "?reprobe=1", "primary")]);
      if (sent) sentAny = true;
      else {
        sentAll = false;
        for (const d of deliveries) if (d.rec.recorded) warnings.push(
          `⚠️ ${d.label} link couldn't be sent; <code>${escapeHtml(d.name)}</code> ` +
          "is recorded in My Keys — 📋 Re-copy it there, or delete if unused.");
      }
    }
  }
  if (sentAll && sentAny) return true;
  if (sentAny) {
    if (opts.state) opts.state.failed = true;
    await sendText(env, chatId,
      (warnings.length ? warnings.join("\n") + "\n" : "") +
      "⚠️ Link couldn't be sent — check My Keys / re-copy.", fetchImpl, ui, admin);
    return true;
  }
  return fail(
    warnings.length ? warnings.join("\n")
      : `⚠️ Couldn't send the config. Please run /mywg again for a fresh one.`);
}


const TERMINATE_NOTE = "<i>Terminate deletes the device (new keys); old keys are soft-only.</i>";
const expiryText = (r) => typeof r.expires_at === "number" && Number.isFinite(r.expires_at)
  ? `expires ${issTime(r.expires_at)} (enforced at next daily sweep)` : "no expiry";

export function adminMenu() {
  return { inline_keyboard: [
    [btn("🧾 My Keys", "adm:list"), btn("📊 Stats", "adm:stats")],
    [btn("⚙️ Settings", "adm:settings"), btn("🏠 Home", "menu")],
  ] };
}

async function adminReply(env, chatId, text, fetchImpl, markup = adminMenu(), ui = null) {
  // One tab: callbacks AND text commands edit the same message.
  const r = await renderTab(env, chatId, text, markup, fetchImpl, ui);
  return r.ok;
}

// Per-issuance (one-by-one) management. Callback data stays far under
// Telegram's 64-byte limit: "adm:termok:" + 8-hex ID = 19 bytes.
const issTime = (ts) => typeof ts === "number" && Number.isFinite(ts)
  ? new Date(ts).toISOString().slice(0, 16).replace("T", " ") + "Z" : "?";
const issLine = (r) =>
  `${r.status === "active" ? "🟢" : "⚪"} <code>${escapeHtml(issuanceLabel(r))}</code> ${escapeHtml(r.type)}${r.banned ? " 👤🚫" : ""}` +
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
// Clear, actionable failure text. decrypt-failed (P1a) means the
// record + ciphertext were KEPT and the device was NOT deleted.
const failText = (r) => r?.reason === "decrypt-failed"
  ? "decrypt-failed — record + ciphertext kept, device NOT deleted. " +
    "Restore the correct REGISTRY_ENCRYPTION_KEY in Vercel, redeploy, then retry."
  : `${r?.reason || "failed"}.`;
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
// 📋 Re-copy (Thio 2026-12-30): active keys only; old keys without
// stored encrypted blocks are labelled unavailable up front.
const issRecopyRow = (r) => r.status !== "active" ? []
  : [btn((r.copy || r.subEnc) ? "📋 Re-copy link" : "📋 Re-copy (unavailable)", `adm:recopy:${r.id}`,
      (r.copy || r.subEnc) ? "primary" : undefined)];
// Detail = primary action first, then grouped management; expiry
// presets live one level down (progressive disclosure, not 9 rows).
function issDetailKeyboard(r) {
  return { inline_keyboard: [
    issRecopyRow(r),
    ...(r.status === "active" ? [[btn("Expiry & limits", `adm:limits:${r.id}`),
      btn("✏️ Edit endpoint", `adm:editend:${r.id}`)]] : []),
    issDetailButtons(r),
    issDeleteRow(r),
    backToKeys,
  ].filter((row) => row.length) };
}
const limitNote = (r) => r.enforceable
  ? "<i>Device auto-deleted at next daily sweep after expiry.</i>"
  : "<i>⚠️ Soft-only: no retained credentials, device can't be deleted.</i>";
// Settings keyboard: live service toggles + default-expiry presets.
function settingsKeyboard(st) {
  const tog = (svc) => btn(`${svc}: ${st.services[svc] === "on" ? "On" : "Off"}`,
    `adm:tog:${svc}`, st.services[svc] === "on" ? "success" : "danger");
  return { inline_keyboard: [
    [tog("global"), tog("mywg")],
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
  customEndpoint: ["Custom endpoint", "host:port — e.g. <code>162.159.198.1:443</code>"],
  portOverride: ["Port override", "1-65535, or <code>off</code>"],
};
export function serverEditorMessage(sv) {
  const mark = (m) => sv.endpointMode === m ? " ✓" : "";
  return {
    text: "<b>🖥 Server editor</b>\n<i>Hiddify MASQUE · applies to new MYWG/FPWG keys.</i>\n\n" +
      `Endpoint   <b>${escapeHtml(sv.endpointMode)}</b>${sv.endpointMode === "custom" ? " · <code>" + escapeHtml(sv.customEndpoint) + "</code>" : ""}\n` +
      `Port       <b>${sv.portOverride ?? "443"}</b>\n` +
      `Hiddify    scanner <b>${sv.scanner ? "on" : "off"}</b> · vhttp <b>${escapeHtml(sv.vhttp)}</b>`,
    reply_markup: { inline_keyboard: [
      [btn(`📌 Fixed${mark("fixed")}`, "adm:srv:mode:fixed"),
       btn(`✏️ Custom${mark("custom")}`, "adm:srv:mode:custom")],
      [btn("✏️ Custom endpoint", "adm:srv:edit:customEndpoint"),
       btn("✏️ Port override", "adm:srv:edit:portOverride")],
      [btn(`Scanner: ${sv.scanner ? "on" : "off"}`, "adm:srv:scanner",
         sv.scanner ? "success" : "danger"),
       btn(`vhttp: ${sv.vhttp}`, "adm:srv:vhttp")],
      [btn("♻️ Reset defaults", "adm:srv:reset", "danger")],
      [btn("‹ Settings", "adm:settings"), btn("🏠 Home", "menu")],
    ] },
  };
}
/** Non-admin My Keys: OWN keys only, view + re-copy. No admin
 * controls (no terminate/ban/limit/delete/edit). */
export async function handleUserKeys({ chatId, userId }, env, fetchImpl, payload, ui = null) {
  const reply = (text, markup) => adminReply(env, chatId, text, fetchImpl, markup, ui);
  const back = [btn("‹ My Keys", "adm:list"), btn("🏠 Home", "menu")];
  if (!registryConfigured(env))
    return reply("🧾 <b>My Keys</b>\nUnavailable right now.", { inline_keyboard: [back] });
  const [cmd, argRaw] = String(payload || "").trim().split(/\s+/);
  const c = cmd.toLowerCase().replace(/@\w+$/, "");
  const arg = String(argRaw || "").replace(/^<|>$/g, "");
  const own = async (ref) => {
    const item = await getIssuance(env, ref, fetchImpl);
    return item && item.user === userHash(userId, env) ? item : null;
  };
  const view = c.match(/^adm:view:([0-9a-f]{8})$/);
  const recopy = c.match(/^adm:recopy:([0-9a-f]{8})$/);
  if (view || (c === "/keys" && arg)) {
    const item = await own(view ? view[1] : arg);
    if (!item) return reply("⚠️ Key not found.", { inline_keyboard: [back] });
    return reply(
      `<b>ℹ️ ${escapeHtml(issuanceLabel(item))}</b>\n\n` +
      `Type      ${escapeHtml(item.type)}\n` +
      `Status    ${item.status === "active" ? "🟢 active" : "⚪ terminated"}\n` +
      `Issued    ${issTime(item.ts)}\nExpiry    ${expiryText(item)}\n` +
      `Endpoint  <code>${escapeHtml(item.endpoint || "-")}</code>`,
      { inline_keyboard: [issRecopyRow(item), back].filter((r) => r.length) });
  }
  if (recopy || c === "/recopy") {
    const item = await own(recopy ? recopy[1] : arg);
    if (!item) return reply("⚠️ Key not found.", { inline_keyboard: [back] });
    const r = await getSubscriptionLink(env, item.id, fetchImpl);
    if (!r.ok) return reply(
      r.reason === "not-active"
        ? `📋 Re-copy unavailable — <code>${escapeHtml(issuanceLabel(item))}</code> is ${escapeHtml(item.status)}.`
        : `📋 Re-copy unavailable for <code>${escapeHtml(issuanceLabel(item))}</code>.`,
      { inline_keyboard: [back] });
    const name = issuanceLabel(r.item);
    const ok = await sendCodeBlocks(env, chatId, [{
      labelHtml: `<b>📋 ${escapeHtml(name)} subscription link</b>\n` +
        "Copy → Hiddify → Add profile → URL. Shadowrocket: same link + <code>?format=sr</code>.\n" +
        "<i>⚠️ PRIVATE LINK — do not share.</i>",
      content: r.url }], fetchImpl, ui?.messageId);
    return reply(ok
      ? `📋 Re-copied <code>${escapeHtml(name)}</code> subscription link above.`
      : "⚠️ Re-copy failed — try again.", { inline_keyboard: [back] });
  }
  const listCb = c.match(/^adm:list(?::(\d+))?$/);
  if (listCb || c === "/keys") {
    const page = Math.max(0, Number(listCb?.[1] || 0));
    const PAGE = 5;
    const fetched = await listUserIssuances(env, userId, fetchImpl, PAGE + 1, page * PAGE);
    if (!fetched) return reply("⚠️ Registry unavailable.", { inline_keyboard: [back] });
    if (!fetched.length && page === 0) return reply(
      "<b>My Keys</b>\n\nNo keys yet.\nGenerate your first MYWG + FPWG key (1 per month).",
      { inline_keyboard: [[btn("🚀 Generate MYWG + FPWG", "fpwg", "primary")],
        [btn("🏠 Home", "menu")]] });
    if (!fetched.length) return reply(
      "<b>My Keys</b>\n\nNo more keys on this page.",
      { inline_keyboard: [[btn("‹ Previous", `adm:list:${page - 1}`), btn("🏠 Home", "menu")]] });
    const rows = fetched.slice(0, PAGE);
    const nav = [];
    if (page > 0) nav.push(btn("‹ Previous", `adm:list:${page - 1}`));
    if (fetched.length > PAGE) nav.push(btn("Next ›", `adm:list:${page + 1}`));
    return reply(
      `<b>My Keys</b> · page ${page + 1}\n<i>Tap a name to view / re-copy.</i>\n\n${rows.map(issLine).join("\n\n")}`,
      { inline_keyboard: [...rows.map((r) => [btn(`ℹ️ ${issuanceLabel(r)}`, `adm:view:${r.id}`)]),
        ...(nav.length ? [nav] : []), [btn("🏠 Home", "menu")]] });
  }
  return null;
}

/** Admin panel. Non-admins get the generic fallback (no hint). */
export async function handleAdmin({ chatId, userId, messageId }, env, fetchImpl, payload, ui = null) {
  const reply = (text, a, b) => adminReply(env, chatId, text, fetchImpl,
    b ?? (a && typeof a === "object" ? a : undefined), ui);
  if (!isAdmin(userId, env)) return null; // caller sends generic reply
  const [cmd, argRaw, arg2] = String(payload || "").trim().split(/\s+/);
  const c = cmd.toLowerCase().replace(/@\w+$/, "");
  const arg = String(argRaw || "").replace(/^<|>$/g, "");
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
      ? `⏳ <code>${id}</code> limited to <b>${d} day(s)</b> — expires ${issTime(r.expires_at)} (enforced at next daily sweep).\n${limitNote(r)}`
      : `⚠️ Limit failed: ${r.reason}.`, { inline_keyboard: [backToKeys] });
  }
  const limitsCb = c.match(/^adm:limits:([0-9a-f]{8})$/);
  if (limitsCb) {
    const item = await getIssuance(env, limitsCb[1], fetchImpl);
    if (!item) return reply("⚠️ Key not found.", fetchImpl,
      { inline_keyboard: [backToKeys] });
    return reply(
      `<b>Expiry & limits — ${escapeHtml(issuanceLabel(item))}</b>\n\n` +
      `Current: ${expiryText(item)}\n${limitNote(item)}`, fetchImpl,
      { inline_keyboard: [...issControlRows(item),
        [btn(`‹ ${issuanceLabel(item)}`, `adm:view:${item.id}`), btn("🏠 Home", "menu")]] });
  }
  const per = c.match(/^adm:(view|term|termok|ban|uban|unlim|ext|expnow|expok|del|delok|recopy):([0-9a-f]{8})$/);
  if (per) {
    const [, action, id] = per;
    const item = await getIssuance(env, id, fetchImpl);
    if (!item) return reply(
      `⚠️ Issuance <code>${id}</code> not found (registry may be unavailable).`,
      fetchImpl, { inline_keyboard: [backToKeys] });
    if (action === "view") {
      return reply(
        `<b>ℹ️ ${escapeHtml(issuanceLabel(item))}</b>\n\n` +
        `Type      ${escapeHtml(item.type)}\n` +
        `Status    ${item.status === "active" ? "🟢 active" : "⚪ terminated"}\n` +
        `Issued    ${issTime(item.ts)}\n` +
        `Expiry    ${expiryText(item)}\n` +
        `Endpoint  <code>${escapeHtml(item.endpoint || "-")}</code>\n` +
        `Owner     ${issuanceOwnerKind(item, env) === "admin" ? "🛠 admin" : "👤 non-admin"}\n` +
        `User      ${item.banned ? "👤🚫 banned" : "not banned"}\n\n` + TERMINATE_NOTE, fetchImpl,
        issDetailKeyboard(item));
    }
    if (action === "recopy") {
      const r = await getSubscriptionLink(env, id, fetchImpl);
      if (!r.ok) return reply(
        r.reason === "unavailable"
          ? `📋 Re-copy unavailable for <code>${escapeHtml(issuanceLabel(item))}</code> — ` +
            "generated before re-copy storage (or encryption key was unset). Generate a new key."
          : r.reason === "not-active"
          ? `📋 Re-copy unavailable — <code>${escapeHtml(issuanceLabel(item))}</code> is ${escapeHtml(item.status)}.`
          : `⚠️ Re-copy failed: ${r.reason}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      const name = issuanceLabel(r.item);
      // 1 link, 1 message/tab (old copy message deleted).
      const ok = await sendCodeBlocks(env, chatId, [{
      labelHtml: `<b>📋 ${escapeHtml(name)} subscription link</b>\n` +
        "Copy → Hiddify → Add profile → URL. Shadowrocket: same link + <code>?format=sr</code>.\n" +
        "<i>⚠️ PRIVATE LINK — do not share.</i>",
      content: r.url }], fetchImpl, ui?.messageId);
      return ok
        ? reply(`📋 Re-copied <code>${escapeHtml(name)}</code> subscription link above.`,
            fetchImpl, { inline_keyboard: [backToKeys] })
        : reply("⚠️ Re-copy failed — try again.",
            fetchImpl, { inline_keyboard: [backToKeys] });
    }
    if (action === "term") { // confirm step — nothing terminated yet
      if (item.status !== "active") return reply(
        `🛑 <code>${id}</code> is already terminated.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      return reply(
        `<b>🛑 Terminate ${escapeHtml(issuanceLabel(item))}?</b>\nRevokes this key only + bans its user.\n${TERMINATE_NOTE}`,
        fetchImpl, { inline_keyboard: [[
          btn("Terminate", `adm:termok:${id}`, "danger"), btn("Cancel", "adm:list")]] });
    }
    if (action === "termok") {
      const r = await terminateIssuance(env, id, fetchImpl);
      return reply( r.ok
        ? `🛑 Terminated <code>${id}</code>${r.already ? " (already)" : ""} — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only (no retained credentials)"}; user banned from reissue. Other issuances untouched.\n${TERMINATE_NOTE}`
        : `⚠️ Terminate failed: ${failText(r)}`, fetchImpl,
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
        ? `🔄 <code>${id}</code> extended <b>+30d</b> — expires ${issTime(r.expires_at)} (enforced at next daily sweep).\n${limitNote(r)}`
        : `⚠️ Extend failed: ${r.reason}.`, { inline_keyboard: [backToKeys] });
    }
    if (action === "expnow") { // confirm step
      if (item.status !== "active") return reply(
        `🚫 <code>${id}</code> is already ${item.status}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      return reply(
        `<b>🚫 Expire ${escapeHtml(issuanceLabel(item))} now?</b>\nDevice deleted immediately; no ban.\n${TERMINATE_NOTE}`,
        fetchImpl, { inline_keyboard: [[
          btn("Expire now", `adm:expok:${id}`, "danger"), btn("Cancel", "adm:list")]] });
    }
    if (action === "expok") {
      const r = await terminateIssuance(env, id, fetchImpl, { reason: "expired" });
      return reply( r.ok
        ? `🚫 Expired <code>${id}</code> now — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only (no retained credentials)"}; no reissue ban.`
        : `⚠️ Expire failed: ${failText(r)}`, { inline_keyboard: [backToKeys] });
    }
    if (action === "del") { // confirm step — nothing deleted yet
      return reply(
        `<b>🗑 Delete ${escapeHtml(issuanceLabel(item))} completely?</b>\n` +
        "Device deleted (if retained) + record, name and stats removed. " +
        "<b>Irreversible.</b> No reissue ban.",
        fetchImpl, { inline_keyboard: [[
          btn("Delete completely", `adm:delok:${id}`, "danger"), btn("Cancel", "adm:list")]] });
    }
    if (action === "delok") {
      const r = await deleteIssuance(env, id, fetchImpl);
      return reply( r.ok
        ? `🗑 Deleted <code>${escapeHtml(issuanceLabel(r.item))}</code> completely — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED; " : r.softOnly ? "soft-only (no retained credentials); " : ""}` +
          "record, name and stats removed."
        : `⚠️ Delete failed: ${failText(r)}`, fetchImpl,
        { inline_keyboard: [backToKeys] });
    }
    const ban = action === "ban";
    const ok = await setUserBan(env, item.user, ban, fetchImpl);
    return reply( ok
      ? `${ban ? "👤🚫 User banned" : "🔓 User unbanned"} (issuance <code>${id}</code>). ` +
        `Issuance status unchanged: <b>${escapeHtml(item.status)}</b>.`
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
          ? `♾️ <code>${escapeHtml(arg)}</code> is now <b>unlimited</b> — no expiry.`
          : `⏳ <code>${escapeHtml(arg)}</code> limited to <b>${days} day(s)</b> — expires ${issTime(r.expires_at)} (enforced at next daily sweep).\n${limitNote(r)}`)
      : `⚠️ Limit failed: ${r.reason}.`);
  }
  const togCb = c.match(/^adm:tog:(global|mywg)$/);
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
  if (c === "/recopy") {
    const item = arg ? await getIssuance(env, arg, fetchImpl) : null;
    if (!item) return reply(
      `⚠️ Re-copy failed: not-found. Usage: <code>/recopy &lt;name|id&gt;</code> (e.g. MYWG01AA)`,
      fetchImpl, { inline_keyboard: [backToKeys] });
    return handleAdmin({ chatId, userId }, env, fetchImpl, `adm:recopy:${item.id}`, ui);
  }
  if (c === "/delete") { // confirm required, same as the button
    const item = arg ? await getIssuance(env, arg, fetchImpl) : null;
    if (!item) return reply(
      `⚠️ Delete failed: not-found. Usage: <code>/delete &lt;name|id&gt;</code> (e.g. MYWG01AA)`);
    return reply(
      `<b>🗑 Delete ${escapeHtml(issuanceLabel(item))} completely?</b>\n` +
      "Device deleted (if retained) + record, name and stats removed. " +
      "<b>Irreversible.</b> No reissue ban.",
      fetchImpl, { inline_keyboard: [[
        btn("Delete completely", `adm:delok:${item.id}`, "danger"), btn("Cancel", "adm:list")]] });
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
        btn(`Delete ${n} records`, "adm:cleanupok", "danger"), btn("Cancel", "adm:settings")]] });
  }
  if (c === "adm:cleanupok") {
    const r = await deleteDeadIssuances(env, fetchImpl);
    return reply( r.ok
      ? `🗑 Deleted ${r.deleted} terminated/expired record(s) completely` +
        `${r.failed ? ` (${r.failed} failed and kept — retry; check REGISTRY_ENCRYPTION_KEY if decrypt failed)` : ""}. Active keys untouched.`
      : "⚠️ Cleanup failed (registry unavailable).", fetchImpl,
      { inline_keyboard: [[btn("🧾 My Keys", "adm:list"), btn("⚙️ Settings", "adm:settings")],
        [btn("‹ Admin", "adm:home"), btn("🏠 Home", "menu")]] });
  }
  if (c === "/terminate") {
    const r = await terminateIssuance(env, arg, fetchImpl);
    return reply( r.ok
      ? `🛑 Terminated <code>${escapeHtml(arg)}</code>${r.already ? " (already)" : ""} — ` +
        `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only"}; user banned from reissue.\n${TERMINATE_NOTE}`
      : `⚠️ Terminate failed: ${failText(r)} Usage: <code>/terminate &lt;name|id&gt;</code> (e.g. MYWG01AA)`);
  }
  if (c === "adm:termall") { // P0: confirm gate, like delete/cleanup
    const st = await adminStats(env, fetchImpl);
    if (!st) return reply( "⚠️ Registry unavailable.");
    if (st.active === 0) return reply(
      "🛑 No active keys to terminate.", fetchImpl,
      { inline_keyboard: [[btn("⚙️ Settings", "adm:settings"), btn("🏠 Home", "menu")]] });
    return reply(
      `<b>🛑 Terminate ALL ${st.active} active key(s)?</b>\n` +
      "Every device deleted (where retained) + every user banned from reissue. " +
      `<b>Irreversible.</b>\n${TERMINATE_NOTE}`,
      fetchImpl, { inline_keyboard: [[
        btn(`Terminate all ${st.active}`, "adm:termallok", "danger"),
        btn("Cancel", "adm:settings")]] });
  }
  if (c === "/terminateall" || c === "adm:termallok") {
    if (arg !== "yes" && c === "/terminateall") {
      return reply(
        `🛑 Terminate ALL issuances + ban all their users?\n${TERMINATE_NOTE}\n` +
        "Send <code>/terminateall yes</code> to confirm, or tap below.",
        fetchImpl, { inline_keyboard: [[
          btn("Terminate all", "adm:termallok", "danger"),
          btn("Cancel", "adm:settings")]] });
    }
    const r = await terminateAll(env, fetchImpl);
    return reply( r.ok
      ? `🛑 Terminated ${r.terminated} issuance(s) (${r.devicesDeleted} device(s) deleted); ` +
        `users banned from reissue.` +
        (r.failed ? `\n⚠️ ${r.failed} failed and were kept (e.g. decrypt-failed — ` +
          "restore REGISTRY_ENCRYPTION_KEY, then retry)." : "") +
        `\n${TERMINATE_NOTE}`
      : "⚠️ Terminate-all failed (registry unavailable).", fetchImpl,
      { inline_keyboard: [backToKeys] });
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
        "Usage: <code>/toggle global|mywg on|off</code>");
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
      `<b>ℹ️ ${escapeHtml(issuanceLabel(item))}</b>\n\n` +
      `Type      ${escapeHtml(item.type)}\n` +
      `Status    ${item.status === "active" ? "🟢 active" : "⚪ terminated"}\n` +
      `Issued    ${issTime(item.ts)}\nExpiry    ${expiryText(item)}\n` +
      `Endpoint  <code>${escapeHtml(item.endpoint || "-")}</code>\n\n` + TERMINATE_NOTE, fetchImpl,
      issDetailKeyboard(item));
  }
  // Separate Admin Keys / Non-admin Keys (Thio 2026-12-31):
  // adm:list = section overview with counts; adm:list:admin|user:<page>
  // = that section only. Legacy adm:list:<page> opens the overview.
  const listCb = c.match(/^adm:list(?::(admin|user))?(?::(\d+))?$/);
  if (listCb || c === "/keys") {
    const PAGE = 5;
    const section = listCb?.[1] || null;
    const page = Math.max(0, Number(listCb?.[2] || 0));
    const split = await listIssuancesByOwner(env, section || "admin",
      fetchImpl, section ? PAGE + 1 : 0, section ? page * PAGE : 0);
    if (!split) return reply( "⚠️ Registry unavailable.");
    const { counts } = split;
    const sectionBtns = [
      [btn(`🛠 Admin Keys (${counts.admin.active}/${counts.admin.total})`, "adm:list:admin:0", "primary")],
      [btn(`👤 Non-admin Keys (${counts.user.active}/${counts.user.total})`, "adm:list:user:0")],
    ];
    if (!section) return reply(
      "<b>🧾 Keys</b>\n<i>Active / total, separated by owner.</i>\n\n" +
      `🛠 <b>Admin Keys</b> — <b>${counts.admin.active}</b> active · ${counts.admin.total} total\n` +
      `👤 <b>Non-admin Keys</b> — <b>${counts.user.active}</b> active · ${counts.user.total} total`,
      fetchImpl, { inline_keyboard: [...sectionBtns,
        [btn("🛠 Admin", "adm:home"), btn("🏠 Home", "menu")]] });
    const title = section === "admin" ? "🛠 Admin Keys" : "👤 Non-admin Keys";
    const fetched = split.rows;
    if (!fetched.length && page === 0) return reply(
      `<b>${title}</b>\n\nNo ${section === "admin" ? "admin" : "non-admin"} keys yet.`,
      fetchImpl, { inline_keyboard: [...sectionBtns,
        [btn("‹ Keys", "adm:list"), btn("🏠 Home", "menu")]] });
    if (!fetched.length) return reply(
      `<b>${title}</b>\n\nNo more keys on this page.`, fetchImpl,
      { inline_keyboard: [[btn("‹ Previous", `adm:list:${section}:${page - 1}`),
        btn("‹ Keys", "adm:list")]] });
    const rows = fetched.slice(0, PAGE);
    const nav = [];
    if (page > 0) nav.push(btn("‹ Previous", `adm:list:${section}:${page - 1}`));
    if (fetched.length > PAGE) nav.push(btn("Next ›", `adm:list:${section}:${page + 1}`));
    return reply(
      `<b>${title}</b> · page ${page + 1} · ${counts[section].active} active / ${counts[section].total} total\n` +
      `<i>Tap a name to manage it.</i>\n\n${rows.map(issLine).join("\n\n")}`,
      fetchImpl, { inline_keyboard: [...rows.map(issButtons),
        ...(nav.length ? [nav] : []),
        [btn("‹ Keys", "adm:list"), btn("🛠 Admin", "adm:home"), btn("🏠 Home", "menu")]] });
  }
  // ---- Server editor (admin full edit) ----
  if (c === "adm:server" || c === "/server" || c.startsWith("adm:srv:")) {
    if (c === "adm:srv:cancel") {
      await clearPendingEdit(env, userId, fetchImpl);
    } else if (c.startsWith("adm:srv:mode:")) {
      const r = await setServerSetting(env, "endpointMode", c.slice(13), fetchImpl);
      if (!r.ok) return reply(`⚠️ ${escapeHtml(r.error)}`);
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
      const field = { customendpoint: "customEndpoint",
        portoverride: "portOverride" }[c.slice(13)] || c.slice(13);
      const meta = SERVER_FIELDS[field];
      if (!meta) return reply("⚠️ Unknown field.");
      await setPendingEdit(env, userId, field, fetchImpl);
      const sv0 = await getServerSettings(env, fetchImpl);
      return reply(`<b>✏️ ${meta[0]}</b>\nCurrent: <code>${escapeHtml(sv0[field] ?? "off")}</code>\n` +
        `Send the new value as your next message.\n<i>${meta[1]}</i>`,
        { inline_keyboard: [[btn("Cancel", "adm:srv:cancel", "danger")]] });
    }
    const sv = await getServerSettings(env, fetchImpl);
    const view = serverEditorMessage(sv);
    return reply(view.text, view.reply_markup);
  }
  const editEnd = c.match(/^adm:editend:([0-9a-f]{8})$/);
  if (editEnd) {
    const item = await getIssuance(env, editEnd[1], fetchImpl);
    if (!item) return reply("⚠️ Key not found.", { inline_keyboard: [backToKeys] });
    await setPendingEdit(env, userId, `endpoint:${item.id}`, fetchImpl);
    return reply(`<b>✏️ Edit endpoint — ${escapeHtml(issuanceLabel(item))}</b>\n` +
      `Current: <code>${escapeHtml(item.endpoint || "-")}</code>\n` +
      "Send new <code>host:port</code> as your next message.\n" +
      "<i>Registry only: the delivered key can't change — regenerate MYWG for a key with the new endpoint.</i>",
      { inline_keyboard: [[btn("Cancel", "adm:srv:cancel", "danger")]] });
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
  const splitCounts = (await listIssuancesByOwner(env, "admin", fetchImpl, 0, 0))?.counts;
  const splitLine = splitCounts
    ? `🛠 Admin Keys <b>${splitCounts.admin.active}</b>/${splitCounts.admin.total} · ` +
      `👤 Non-admin Keys <b>${splitCounts.user.active}</b>/${splitCounts.user.total}\n` : "";
  if (c === "adm:stats") {
    return reply(
      "<b>📊 Stats</b>\n\n" + splitLine +
      `Today       <b>${st.today}</b>\nTotal       <b>${st.total}</b>\n` +
      `Active      <b>${st.active}</b>\nTerminated  <b>${st.terminated}</b>\n` +
      `Expired     <b>${st.expired}</b> · ≤7d <b>${st.expiringSoon}</b>\n` +
      `Banned      <b>${st.banned}</b>\nThis hour   <b>${st.regsThisHour}</b>/${GLOBAL_PER_HOUR}\n\n` +
      `<i>Names: MYWG ${st.nameSeq?.MYWG ?? 0} (e.g. MYWG01AA)</i>`,
      fetchImpl, { inline_keyboard: [
        [btn("🧾 My Keys", "adm:list"), btn("⚙️ Settings", "adm:settings")],
        [btn("‹ Admin", "adm:home"), btn("🏠 Home", "menu")]] });
  }
  // /admin + adm:home — panel home, summary only
  return reply(
    "<b>🛠 Admin panel</b>\n\n" + splitLine +
    `Active keys <b>${st.active}</b> · today <b>${st.today}</b> · expiring ≤7d <b>${st.expiringSoon}</b>${warn}`,
    fetchImpl, adminMenu());
}

const toastFor = (payload) => {
  const c = String(payload || "");
  if (c === "noop") return "⏳ Working…";
  if (c === "mywg" || c === "fpwg-now") return "⏳ Generating…";
  if (c.includes(":tog:") || c.startsWith("adm:srv:")) return "✓ Updated";
  if (c.includes("termok") || c.includes("termallok")) return "🛑 Terminated";
  if (c.includes("delok")) return "🗑 Deleted";
  if (c.includes("expok")) return "🚫 Expired";
  if (c.includes(":lim:") || c.includes(":unlim") || c.includes(":ext")) return "✓ Limit updated";
  if (c.includes(":ban:") || c.includes(":uban:")) return "✓ Updated";
  if (c.includes(":recopy:")) return "📋 Re-copying…";
  return "";
};
/** Handle one Telegram update. Returns true if a reply was sent. */
export async function handleUpdate(update, env, fetchImpl = fetch) {
  const cb = update?.callback_query;
  const msg = update?.message;
  const chatId = cb?.message?.chat?.id ?? msg?.chat?.id;
  if (!chatId) return false;
  // Open bot (Thio 2026-12-31): admin unlimited + admin panel;
  // non-admin 1 key per month, own My Keys only. Admin routes for
  // non-admins get exactly "Only admin has access". Fail-closed if
  // ADMIN_IDS unset: nobody (no admin configured = bot closed).
  const senderId = msg?.from?.id ?? cb?.from?.id;
  const admin = isAdmin(senderId, env);
  if (!admin && parseAdminIds(env).size === 0) {
    if (cb) {
      const r = await tg(env, "answerCallbackQuery",
        { callback_query_id: cb.id, text: "Only admin has access" }, fetchImpl);
      return r?.ok === true;
    }
    const r = await tg(env, "sendMessage",
      { chat_id: chatId, text: "Only admin has access" }, fetchImpl);
    return r?.ok === true;
  }

  let payload;
  const ui = cb?.message?.message_id ? { messageId: cb.message.message_id } : { fresh: true };
  if (cb) {
    payload = cb.data || "";
    const adminCb = (String(payload).startsWith("adm:") &&
      !/^adm:(list(:\d+)?|view:[0-9a-f]{8}|recopy:[0-9a-f]{8})$/.test(String(payload))) ||
      ["more", "stats"].includes(String(payload));
    await tg(env, "answerCallbackQuery",
      { callback_query_id: cb.id,
        text: !admin && adminCb ? "Only admin has access" : toastFor(payload) },
      fetchImpl);
  } else if (typeof msg?.web_app_data?.data === "string") {
    payload = msg.web_app_data.data; // Mini App sendData
  } else if (typeof msg?.text === "string") {
    payload = msg.text;
  } else {
    return false; // ignore photos/stickers/etc.
  }

  // Pending editor text input (admin-only gate above): next plain
  // message is the value; /cancel aborts; other commands pass through.
  if (admin && !cb && !payload.trim().startsWith("/")) {
    const pending = await getPendingEdit(env, senderId, fetchImpl).catch(() => null);
    if (pending) {
      await clearPendingEdit(env, senderId, fetchImpl);
      const value = payload.trim();
      if (pending.startsWith("endpoint:")) {
        const r = await setIssuanceEndpoint(env, pending.slice(9), value, fetchImpl);
        return adminReply(env, chatId, r.ok
          ? `✓ <b>${escapeHtml(issuanceLabel(r.item))}</b> endpoint → <code>${escapeHtml(r.endpoint)}</code>\n<i>Registry only — regenerate MYWG for a key using it.</i>`
          : `⚠️ Invalid endpoint: ${escapeHtml(r.error)}. Try again from the key detail.`,
          fetchImpl, { inline_keyboard: [backToKeys] }, ui);
      }
      const r = await setServerSetting(env, pending, value, fetchImpl);
      if (!r.ok) {
        await setPendingEdit(env, senderId, pending, fetchImpl); // retry
        return adminReply(env, chatId,
          `⚠️ Invalid value: ${escapeHtml(r.error)}. Send again, or /cancel.`,
          fetchImpl, { inline_keyboard: [[btn("Cancel", "adm:srv:cancel", "danger")]] }, ui);
      }
      const view = serverEditorMessage(await getServerSettings(env, fetchImpl));
      return adminReply(env, chatId, `✓ Saved.\n\n${view.text}`, fetchImpl, view.reply_markup, ui);
    }
  }
  if (admin && !cb && payload.trim().toLowerCase() === "/cancel") {
    await clearPendingEdit(env, senderId, fetchImpl);
    return sendText(env, chatId, "❌ Edit cancelled.", fetchImpl, ui);
  }

  const cmd = String(payload).trim().split(/\s+/, 1)[0].toLowerCase().replace(/@\w+$/, "");
  if (cmd === "noop") return true; // animated-state button: toast only
  const tabBack = cmd.match(/^tab:(\d+)$/);
  if (tabBack) { // copy block -> back: home on original tab, remove copy
    const home = startMessage(admin);
    const r = await renderTab(env, chatId, home.text, home.reply_markup,
      fetchImpl, { messageId: Number(tabBack[1]) });
    if (ui?.messageId && ui.messageId !== Number(tabBack[1])) {
      await tg(env, "deleteMessage", { chat_id: chatId, message_id: ui.messageId },
        fetchImpl).catch(() => null);
      await clearCopyMessage(env, chatId, fetchImpl).catch(() => null);
    }
    return r.ok;
  }
  // Milestone animator: edits the tapped message through progress
  // frames (spinner + ASCII bar + button label/state). Throttled to
  // >=700ms between edits and deduped by percent — a handful of
  // edits per generation, well inside Telegram rate limits.
  const animator = (label) => {
    let lastPct = -1, lastAt = 0, spin = 0;
    const animatorState = {};
    const tabUi = ui?.messageId ? { ...ui } : { messageId: null, fresh: true };
    const frame = async (pct, stage, force = false) => {
      if (pct === lastPct) return;
      const now = Date.now();
      if (!force && now - lastAt < 700) return;
      lastPct = pct; lastAt = now;
      const f = generationFrame(label, pct, stage, spin++);
      const r = await renderTab(env, chatId, f.text, f.reply_markup,
        fetchImpl, tabUi);
      if (r.messageId) { tabUi.messageId = r.messageId; tabUi.fresh = false; }
    };
    return {
      start: () => frame(10, "starting…", true),
      progress: (pct, stage) => frame(pct, stage),
      state: animatorState,
      done: async (ok) => {
        if (animatorState.failed) return; // error already in tab
        const f = ok ? generationFrame(label, 100, "done")
                     : generationFailedFrame(label);
        await renderTab(env, chatId, f.text, f.reply_markup,
          fetchImpl, tabUi);
      },
      ui: tabUi,
    };
  };
  if (cmd === "/fpwg" || cmd === "fpwg") {
    const offer = fpwgOfferMessage();
    const r = await renderTab(env, chatId, offer.text, offer.reply_markup, fetchImpl, ui);
    return r.ok;
  }
  if (cmd === "fpwg-now") {
    const anim = animator("MYWG + FPWG");
    await anim.start();
    const ok = await handleUsque({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl, "combined", { onProgress: anim.progress, ui: anim.ui, state: anim.state });
    await anim.done(ok);
    return true; // reply rendered in tab (success or error frame)
  }
  if (cmd === "/mywg" || cmd === "/usque" || cmd === "/masque" || cmd === "mywg" || cmd === "usque") {
    const anim = animator("MYWG + FPWG");
    await anim.start();
    const ok = await handleUsque({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl, "combined", { onProgress: anim.progress, ui: anim.ui, state: anim.state });
    await anim.done(ok);
    return true;
  }
  const who = { chatId, userId: msg?.from?.id ?? cb?.from?.id, messageId: msg?.message_id };
  if (!admin && cmd === "/myid") {
    const r = await tg(env, "sendMessage",
      { chat_id: chatId, text: "Only admin has access" }, fetchImpl);
    return r?.ok === true;
  }
  if (cmd === "/myid") {
    const r = await renderTab(env, chatId,
      `Your Telegram user ID: <code>${who.userId ?? "unknown"}</code>`,
      mainMenu(admin), fetchImpl, ui);
    return r.ok;
  }
  const userKeysRoute = cmd === "/keys" || cmd === "/recopy" ||
    /^adm:(list(:\d+)?|view:[0-9a-f]{8}|recopy:[0-9a-f]{8})$/.test(cmd);
  if (!admin && userKeysRoute) {
    const handled = await handleUserKeys(who, env, fetchImpl, payload, ui);
    if (handled !== null) return handled;
  }
  if (!admin && ["/app", "/stats", "more", "stats"].includes(cmd)) {
    if (cb) return true; // toast above already warned
    const r = await tg(env, "sendMessage",
      { chat_id: chatId, text: "Only admin has access" }, fetchImpl);
    return r?.ok === true;
  }
  if (["/admin", "/terminate", "/terminateall", "/toggle", "/setexpiry", "/limit", "/unlimit", "/resetlimits",
       "/unbanall", "/keys", "/delete", "/server", "/recopy"].includes(cmd) || cmd.startsWith("adm:")) {
    if (!admin) { // admin panel/controls: exactly this, nothing else
      if (cb) return true; // toast above already said it
      const r = await tg(env, "sendMessage",
        { chat_id: chatId, text: "Only admin has access" }, fetchImpl);
      return r?.ok === true;
    }
    const handled = await handleAdmin(who, env, fetchImpl, payload, ui);
    if (handled !== null) return handled;
  }
  const reply = await route(payload, fetchImpl, admin);
  const r = await renderTab(env, chatId, reply.text, reply.reply_markup, fetchImpl, ui);
  await maybeSweepExpired(env, fetchImpl).catch(() => null);
  return r.ok;
}

export function secretMatches(given, expected) {
  if (!given || !expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
