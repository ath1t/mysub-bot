// MySub Telegram bot — subscription links published by ath1t/mysub, plus
// /cfwg: fresh WireGuard .conf. /mywg: WireGuard .conf + Hiddify MASQUE json.
// It never proxies traffic.

import { generateWarpAccount, checkCooldown } from "./wgcf.js";
import { generateUsqueAccount, buildHiddifyMasqueConfig } from "./usque.js";
import { checkDurableLimit, GLOBAL_PER_HOUR, USER_PER_DAY } from "./ratelimit.js";
import { isAdmin, recordIssuance, generationGate, adminStats, listRecent,
  getIssuance, setUserBan, terminateIssuance, terminateAll, setService,
  resetLimits, unbanAll, registryConfigured, SERVICES, getExpiryConfig,
  setExpiryDays, encryptionConfigured, maybeSweepExpired,
  setIssuanceLimit, extendIssuance, allocateIssuanceName, issuanceLabel,
  ISSUANCE_NAME_RE } from "./admin.js";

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
      "/mywg — MYWG conf + MYWG Hiddify (private chat only)\n" +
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
      "all nodes, by country, CFWG links, or generate your own CFWG conf / MYWG conf + MYWG Hiddify.",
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
    text: "🚀 Send /mywg in a private chat with me and I'll generate your MYWG conf + MYWG Hiddify.",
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
    reply_markup: { inline_keyboard: [[btn("🏠 Menu", "menu")]] },
  }, fetchImpl).catch(() => ({ ok: false }));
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
  form.append("reply_markup", JSON.stringify({ inline_keyboard: [[btn("🏠 Menu", "menu")]] }));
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
  let profile, account;
  try {
    ({ profile, account } = await generateWarpAccount(fetchImpl,
      { useFreeport: gate.freeport !== false }));
  } catch {
    return sendText(env, chatId,
      "⚠️ " + name + " generation failed right now (Cloudflare may be rate-limiting). " +
      "Please try " + command + " again in a few minutes.", fetchImpl);
  }
  const expiry = await getExpiryConfig(env, fetchImpl);
  const expiryLine = expiry.enforceable && account
    ? `\n⏳ Expires in ${expiry.days} day(s) — device auto-deleted after that.` : "";
  const issName = await allocateIssuanceName(env, "cfwg", fetchImpl);
  const sent = await sendCode(env, chatId,
    emoji + " " + (issName || name + " conf") + " — " + blurb + ". Tap code block to copy, paste into WireGuard / Hiddify / sing-box.\n" +
    "⚠️ PRIVATE KEY inside — don't share or forward. Delete after importing. Lost it? Run " + command + " for a fresh one." + expiryLine,
    issName ? `# ${issName}\n` + profile : profile, fetchImpl);
  if (!sent) {
    return sendText(env, chatId,
      "⚠️ Couldn't send the config. Please run " + command + " again for a fresh one.", fetchImpl);
  }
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
  const [masque, warp] = await Promise.allSettled([
    generateUsqueAccount(fetchImpl),
    generateWarpAccount(fetchImpl, { useFreeport: gate.freeport !== false }),
  ]);
  const expiry = await getExpiryConfig(env, fetchImpl);
  const expiryLine = expiry.enforceable
    ? `\n⏳ Expires in ${expiry.days} day(s) — device auto-deleted after that.` : "";
  const confName = warp.status === "fulfilled"
    ? await allocateIssuanceName(env, "mywg-conf", fetchImpl) : null;
  const hidName = masque.status === "fulfilled"
    ? await allocateIssuanceName(env, "mywg-hiddify", fetchImpl) : null;
  const hiddify = masque.status === "fulfilled"
    ? (() => { try { return { status: "fulfilled", account: masque.value.account,
          value: buildHiddifyMasqueConfig(JSON.parse(masque.value.config),
            hidName || "MYWG Hiddify") }; }
        catch (e) { return { status: "rejected", reason: e }; } })()
    : masque;
  const mywgConf = warp.status === "fulfilled"
    ? { status: "fulfilled", account: warp.value.account,
        value: `# ${confName || "MYWG conf"}\n` + warp.value.profile } : warp;
  const docs = [
    { result: mywgConf, label: "MYWG conf", name: confName, type: "mywg-conf",
      caption: `🔑 1/2 ${confName || "MYWG conf"} — tap code block to copy, paste into WireGuard / Hiddify / sing-box.\n` +
        "⚠️ PRIVATE KEY inside — don't share or forward. Delete after importing." + expiryLine },
    { result: hiddify, label: "MYWG Hiddify", name: hidName, type: "mywg-hiddify",
      file: hidName ? `${hidName}.json` : "MYWG Hiddify.json",
      caption: `📱 2/2 ${hidName || "MYWG Hiddify"} (v5.5.5+) — save/open this file, import into Hiddify as a profile (Add profile → file). Paste-JSON fails in Hiddify, file import works.\n` +
        "⚠️ PRIVATE KEY inside — don't share or forward. Delete after importing." + expiryLine },
  ];
  let sentAny = false;
  const failed = [];
  for (const doc of docs) {
    if (doc.result.status !== "fulfilled") { failed.push(doc.label); continue; }
    const sent = doc.file
      ? await sendDocument(env, chatId, doc.file, doc.result.value, doc.caption, fetchImpl)
      : await sendCode(env, chatId, doc.caption, doc.result.value, fetchImpl);
    if (sent) { sentAny = true;
      await recordIssuance(env, { type: doc.type, name: doc.name,
        userId, account: doc.result.account,
        endpoint: (String(doc.result.value).match(/Endpoint = (.+)/) || [])[1] || "masque" }, fetchImpl);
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


const TERMINATE_NOTE = "🛑 Terminate deletes the Cloudflare device when encrypted " +
  "credentials are retained (new issuances); old issuances without them are " +
  "soft-only (registry revoke + reissue ban).";
const expiryText = (r) => r.expires_at
  ? `expires ${issTime(r.expires_at)}` : "no expiry";

export function adminMenu() {
  return { inline_keyboard: [
    [btn("📊 Stats", "adm:stats"), btn("🧾 Recent keys", "adm:list")],
    [btn("🛑 Terminate all", "adm:termall"), btn("♻️ Reset limits", "adm:reset")],
    [btn("🔓 Unban all", "adm:unban"), btn("🏠 Menu", "menu")],
  ] };
}

async function adminReply(env, chatId, text, fetchImpl, markup = adminMenu()) {
  const sent = await tg(env, "sendMessage", { chat_id: chatId, text,
    parse_mode: "HTML", disable_web_page_preview: true, reply_markup: markup }, fetchImpl);
  return sent?.ok === true;
}

// Per-issuance (one-by-one) management. Callback data stays far under
// Telegram's 64-byte limit: "adm:termok:" + 8-hex ID = 19 bytes.
const issTime = (ts) => new Date(ts).toISOString().slice(0, 16).replace("T", " ") + "Z";
const issLine = (r) =>
  `<code>${issuanceLabel(r)}</code> ${escapeHtml(r.type)} ${r.status === "active" ? "🟢 active" : "🛑 terminated"}` +
  `${r.banned ? " 👤🚫" : ""}\n  ${issTime(r.ts)} · ${escapeHtml(r.endpoint || "-")} · ${expiryText(r)}`;
function issButtons(r) {
  const row = [btn(`ℹ️ ${issuanceLabel(r)}`, `adm:view:${r.id}`)];
  if (r.status === "active") row.push(btn("🛑 Terminate", `adm:term:${r.id}`));
  row.push(r.banned ? btn("🔓 Unban user", `adm:uban:${r.id}`)
                    : btn("👤 Ban user", `adm:ban:${r.id}`));
  return row;
}
const backToKeys = [btn("🧾 Recent keys", "adm:list"), btn("🛠 Admin", "adm:stats")];
// Full per-key control rows for the detail view (active keys only).
function issControlRows(r) {
  if (r.status !== "active") return [];
  return [
    [btn("⏳ 1d", `adm:lim:${r.id}:1`), btn("⏳ 7d", `adm:lim:${r.id}:7`),
     btn("⏳ 30d", `adm:lim:${r.id}:30`), btn("⏳ 90d", `adm:lim:${r.id}:90`)],
    [btn("♾️ Unlimited", `adm:unlim:${r.id}`), btn("🔄 Extend +30d", `adm:ext:${r.id}`)],
    [btn("🚫 Expire now", `adm:expnow:${r.id}`)],
  ];
}
const limitNote = (r) => r.enforceable
  ? "Device will be auto-deleted at expiry."
  : "⚠️ No retained credentials/key for this key — expiry marks it expired but cannot delete the delivered conf's device (soft-only).";
// Settings keyboard: live service toggles + default-expiry presets.
function settingsKeyboard(st) {
  const tog = (svc) => btn(`${svc}: ${st.services[svc] === "on" ? "🟢 on" : "🔴 off"}`,
    `adm:tog:${svc}`);
  return { inline_keyboard: [
    [btn("📊 Stats", "adm:stats"), btn("🧾 Recent keys", "adm:list")],
    [tog("global"), tog("cfwg")],
    [tog("mywg"), tog("freeport")],
    [btn("⏳ Default: never", "adm:setexp:0"), btn("⏳ 7d", "adm:setexp:7"),
     btn("⏳ 30d", "adm:setexp:30"), btn("⏳ 90d", "adm:setexp:90")],
    [btn("🛑 Terminate all", "adm:termall"), btn("♻️ Reset limits", "adm:reset")],
    [btn("🔓 Unban all", "adm:unban"), btn("🏠 Menu", "menu")],
  ] };
}

/** Admin panel. Non-admins get the generic fallback (no hint). */
export async function handleAdmin({ chatId, userId }, env, fetchImpl, payload) {
  if (!isAdmin(userId, env)) return null; // caller sends generic reply
  const [cmd, arg, arg2] = String(payload || "").trim().split(/\s+/);
  const c = cmd.toLowerCase();
  if (!registryConfigured(env)) {
    return adminReply(env, chatId,
      "🛠 <b>Admin</b>\nRegistry not configured (UPSTASH_REDIS_REST_* unset) — panel data unavailable.", fetchImpl);
  }
  // One-by-one callbacks: adm:view|term|termok|ban|uban:<8-hex id>.
  // Admin gate above already applied; malformed IDs fall through safely.
  const limCb = c.match(/^adm:lim:([0-9a-f]{8}):(1|7|30|90)$/);
  if (limCb) {
    const [, id, d] = limCb;
    const r = await setIssuanceLimit(env, id, Number(d), fetchImpl);
    return adminReply(env, chatId, r.ok
      ? `⏳ <code>${id}</code> limited to <b>${d} day(s)</b> — expires ${issTime(r.expires_at)}.\n${limitNote(r)}`
      : `⚠️ Limit failed: ${r.reason}.`, fetchImpl, { inline_keyboard: [backToKeys] });
  }
  const per = c.match(/^adm:(view|term|termok|ban|uban|unlim|ext|expnow|expok):([0-9a-f]{8})$/);
  if (per) {
    const [, action, id] = per;
    const item = await getIssuance(env, id, fetchImpl);
    if (!item) return adminReply(env, chatId,
      `⚠️ Issuance <code>${id}</code> not found (registry may be unavailable).`,
      fetchImpl, { inline_keyboard: [backToKeys] });
    if (action === "view") {
      return adminReply(env, chatId,
        `ℹ️ <b>Issuance ${issuanceLabel(item)}</b>\nID: <code>${id}</code>\nType: <b>${escapeHtml(item.type)}</b>\n` +
        `Status: <b>${item.status === "active" ? "🟢 active" : "🛑 terminated"}</b>\n` +
        `Issued: ${issTime(item.ts)} · ${expiryText(item)}\nEndpoint: <code>${escapeHtml(item.endpoint || "-")}</code>\n` +
        `User: <code>${escapeHtml(String(item.user).slice(0, 8))}…</code> ${item.banned ? "👤🚫 banned from reissue" : "not banned"}\n` +
        TERMINATE_NOTE, fetchImpl,
        { inline_keyboard: [issButtons(item), ...issControlRows(item), backToKeys] });
    }
    if (action === "term") { // confirm step — nothing terminated yet
      if (item.status !== "active") return adminReply(env, chatId,
        `🛑 <code>${id}</code> is already terminated.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      return adminReply(env, chatId,
        `🛑 Terminate <code>${issuanceLabel(item)}</code> (${escapeHtml(item.type)}, ${issTime(item.ts)})?\n` +
        `This revokes this one issuance and bans its user from reissue. Others stay untouched.\n${TERMINATE_NOTE}`,
        fetchImpl, { inline_keyboard: [[
          btn("✅ Yes, terminate", `adm:termok:${id}`), btn("❌ Cancel", "adm:list")]] });
    }
    if (action === "termok") {
      const r = await terminateIssuance(env, id, fetchImpl);
      return adminReply(env, chatId, r.ok
        ? `🛑 Terminated <code>${id}</code>${r.already ? " (already)" : ""} — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only (no retained credentials)"}; user banned from reissue. Other issuances untouched.\n${TERMINATE_NOTE}`
        : `⚠️ Terminate failed: ${r.reason}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
    }
    if (action === "unlim") {
      const r = await setIssuanceLimit(env, id, null, fetchImpl);
      return adminReply(env, chatId, r.ok
        ? `♾️ <code>${id}</code> is now <b>unlimited</b> — no expiry.`
        : `⚠️ Unlimit failed: ${r.reason}.`, fetchImpl, { inline_keyboard: [backToKeys] });
    }
    if (action === "ext") {
      const r = await extendIssuance(env, id, 30, fetchImpl);
      return adminReply(env, chatId, r.ok
        ? `🔄 <code>${id}</code> extended <b>+30d</b> — expires ${issTime(r.expires_at)}.\n${limitNote(r)}`
        : `⚠️ Extend failed: ${r.reason}.`, fetchImpl, { inline_keyboard: [backToKeys] });
    }
    if (action === "expnow") { // confirm step
      if (item.status !== "active") return adminReply(env, chatId,
        `🚫 <code>${id}</code> is already ${item.status}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      return adminReply(env, chatId,
        `🚫 Expire <code>${issuanceLabel(item)}</code> (${escapeHtml(item.type)}) NOW?\n` +
        `Device deleted immediately (when credentials retained); no reissue ban.\n${TERMINATE_NOTE}`,
        fetchImpl, { inline_keyboard: [[
          btn("✅ Yes, expire now", `adm:expok:${id}`), btn("❌ Cancel", "adm:list")]] });
    }
    if (action === "expok") {
      const r = await terminateIssuance(env, id, fetchImpl, { reason: "expired" });
      return adminReply(env, chatId, r.ok
        ? `🚫 Expired <code>${id}</code> now — ` +
          `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only (no retained credentials)"}; no reissue ban.`
        : `⚠️ Expire failed: ${r.reason}.`, fetchImpl, { inline_keyboard: [backToKeys] });
    }
    const ban = action === "ban";
    const ok = await setUserBan(env, item.user, ban, fetchImpl);
    return adminReply(env, chatId, ok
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
      return adminReply(env, chatId,
        "Usage: <code>/limit &lt;name|id&gt; &lt;days|unlimited&gt;</code> · <code>/unlimit &lt;name|id&gt;</code> (e.g. MYWG01AA)",
        fetchImpl);
    }
    const r = await setIssuanceLimit(env, arg, days, fetchImpl);
    return adminReply(env, chatId, r.ok
      ? (days === null
          ? `♾️ <code>${arg}</code> is now <b>unlimited</b> — no expiry.`
          : `⏳ <code>${arg}</code> limited to <b>${days} day(s)</b> — expires ${issTime(r.expires_at)}.\n${limitNote(r)}`)
      : `⚠️ Limit failed: ${r.reason}.`, fetchImpl);
  }
  const togCb = c.match(/^adm:tog:(global|cfwg|mywg|freeport)$/);
  if (togCb) {
    const st0 = await adminStats(env, fetchImpl);
    if (!st0) return adminReply(env, chatId, "⚠️ Registry unavailable.", fetchImpl);
    const svc = togCb[1];
    const on = st0.services[svc] !== "on"; // flip
    const ok = await setService(env, svc, on, fetchImpl);
    if (!ok) return adminReply(env, chatId, "⚠️ Toggle failed.", fetchImpl);
    // fall through to settings view below with fresh state
  }
  const setExpCb = c.match(/^adm:setexp:(0|7|30|90)$/);
  if (setExpCb) {
    const ok = await setExpiryDays(env, Number(setExpCb[1]), fetchImpl);
    if (!ok) return adminReply(env, chatId, "⚠️ Set expiry failed.", fetchImpl);
    // fall through to settings view below
  }
  if (c === "/terminate") {
    const r = await terminateIssuance(env, arg, fetchImpl);
    return adminReply(env, chatId, r.ok
      ? `🛑 Terminated <code>${escapeHtml(arg)}</code>${r.already ? " (already)" : ""} — ` +
        `${r.deviceDeleted ? "Cloudflare device DELETED" : "soft-only"}; user banned from reissue.\n${TERMINATE_NOTE}`
      : `⚠️ Terminate failed: ${r.reason}. Usage: <code>/terminate &lt;name|id&gt;</code> (e.g. MYWG01AA)`, fetchImpl);
  }
  if (c === "/terminateall" || c === "adm:termall") {
    if (arg !== "yes" && c === "/terminateall") {
      return adminReply(env, chatId,
        `🛑 Terminate ALL issuances + ban all their users?\n${TERMINATE_NOTE}\nSend <code>/terminateall yes</code> to confirm.`, fetchImpl);
    }
    const r = await terminateAll(env, fetchImpl);
    return adminReply(env, chatId, r.ok
      ? `🛑 Terminated ${r.terminated} issuance(s); users banned from reissue.\n${TERMINATE_NOTE}`
      : "⚠️ Terminate-all failed (registry unavailable).", fetchImpl);
  }
  if (c === "/setexpiry") {
    const days = Number(arg);
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      return adminReply(env, chatId,
        "Usage: <code>/setexpiry &lt;days&gt;</code> (0 = never, applies to new issuances)", fetchImpl);
    }
    const ok = await setExpiryDays(env, days, fetchImpl);
    return adminReply(env, chatId, ok
      ? `⏳ Expiry for new issuances: <b>${days === 0 ? "never" : days + " day(s)"}</b>.` +
        (encryptionConfigured(env) ? "" :
          "\n⚠️ REGISTRY_ENCRYPTION_KEY unset in Vercel — real expiry INACTIVE until set (32-byte base64) + redeploy.")
      : "⚠️ Set expiry failed.", fetchImpl);
  }
  if (c === "/toggle") {
    const svc = String(arg || "").toLowerCase();
    const on = String(arg2 || "").toLowerCase() === "on";
    if (!SERVICES.includes(svc) || !["on", "off"].includes(String(arg2 || "").toLowerCase())) {
      return adminReply(env, chatId,
        "Usage: <code>/toggle global|cfwg|mywg|freeport on|off</code>", fetchImpl);
    }
    const ok = await setService(env, svc, on, fetchImpl);
    return adminReply(env, chatId, ok ? `🔀 ${svc} → <b>${on ? "on" : "off"}</b>` : "⚠️ Toggle failed.", fetchImpl);
  }
  if (c === "adm:reset" || c === "/resetlimits") {
    const ok = await resetLimits(env, fetchImpl);
    return adminReply(env, chatId, ok ? "♻️ Rate-limit counters reset." : "⚠️ Reset failed.", fetchImpl);
  }
  if (c === "adm:unban" || c === "/unbanall") {
    const ok = await unbanAll(env, fetchImpl);
    return adminReply(env, chatId, ok ? "🔓 All bans cleared." : "⚠️ Unban failed.", fetchImpl);
  }
  if (c === "/keys" && arg) { // search one by name/id
    const item = await getIssuance(env, arg, fetchImpl);
    if (!item) return adminReply(env, chatId,
      `⚠️ <code>${escapeHtml(arg)}</code> not found.`, fetchImpl,
      { inline_keyboard: [backToKeys] });
    return adminReply(env, chatId,
      `ℹ️ <b>Issuance ${issuanceLabel(item)}</b>\nID: <code>${item.id}</code>\nType: <b>${escapeHtml(item.type)}</b>\n` +
      `Status: <b>${item.status === "active" ? "🟢 active" : "🛑 terminated"}</b>\n` +
      `Issued: ${issTime(item.ts)} · ${expiryText(item)}\nEndpoint: <code>${escapeHtml(item.endpoint || "-")}</code>\n` +
      TERMINATE_NOTE, fetchImpl,
      { inline_keyboard: [issButtons(item), ...issControlRows(item), backToKeys] });
  }
  if (c === "adm:list" || c === "/keys") {
    const rows = await listRecent(env, fetchImpl, 10);
    if (!rows) return adminReply(env, chatId, "⚠️ Registry unavailable.", fetchImpl);
    if (!rows.length) return adminReply(env, chatId,
      "🧾 <b>Recent conf/keys</b>\n(no issuances yet)", fetchImpl);
    // One row of buttons per issuance: detail / terminate / ban-unban.
    return adminReply(env, chatId,
      `🧾 <b>Recent conf/keys</b> — manage one by one:\n${rows.map(issLine).join("\n")}\n\n${TERMINATE_NOTE}`,
      fetchImpl, { inline_keyboard: [...rows.map(issButtons), backToKeys] });
  }
  const st = await adminStats(env, fetchImpl);
  if (!st) return adminReply(env, chatId, "⚠️ Registry unavailable.", fetchImpl);
  const svcLine = SERVICES.map((k) => `${k}:${st.services[k] === "on" ? "🟢" : "🔴"}`).join(" ");
  return adminReply(env, chatId,
    "🛠 <b>Admin panel</b>\n" +
    `Issued today: <b>${st.today}</b> · total: <b>${st.total}</b>\n` +
    `Active: <b>${st.active}</b> · terminated: <b>${st.terminated}</b> · expired: <b>${st.expired}</b> · banned users: <b>${st.banned}</b>\n` +
    `⏳ Expiry: <b>${st.expiryDays === 0 ? "never" : st.expiryDays + " day(s)"}</b> for new issuances · expiring ≤7d: <b>${st.expiringSoon}</b>` +
    (st.encryptionConfigured ? "\n" :
      "\n⚠️ REGISTRY_ENCRYPTION_KEY unset — real expiry/terminate-delete INACTIVE. Set 32-byte base64 in Vercel env + redeploy.\n") +
    "Set: <code>/setexpiry 30</code> (0=never) · " +
    `Registrations this hour: <b>${st.regsThisHour}</b>/${GLOBAL_PER_HOUR}\n` +
    `⚙️ <b>Settings</b> (tap buttons below to change)\n` +
    `Servers/services: ${svcLine} — toggles block non-admins only; you bypass them\n` +
    `Default expiry: <b>${st.expiryDays === 0 ? "never" : st.expiryDays + " day(s)"}</b> · ` +
    `Limits: ${GLOBAL_PER_HOUR}/hour global · ${USER_PER_DAY}/day per user · 60s cooldown — ` +
    `<b>admin unlimited</b> (no cooldown/caps/ban/toggle blocks)\n` +
    "Per-key: 🧾 Recent keys → ℹ️ detail → ⏳ 1/7/30/90d · ♾️ Unlimited · " +
    "🔄 Extend +30d · 🚫 Expire now · 🛑 Terminate · 👤 Ban/Unban\n" +
    `🏷 Names: CFWG seq <b>${st.nameSeq?.CFWG ?? 0}</b> · MYWG seq <b>${st.nameSeq?.MYWG ?? 0}</b> ` +
    "(e.g. MYWG01AA) — search/manage by name: <code>/keys MYWG01AA</code>\n" +
    "Commands: <code>/limit &lt;name|id&gt; &lt;days|unlimited&gt;</code> · <code>/unlimit &lt;name|id&gt;</code> · " +
    "<code>/setexpiry &lt;days&gt;</code> · <code>/toggle cfwg off</code> · " +
    "<code>/terminate &lt;name|id&gt;</code>\n" + TERMINATE_NOTE,
    fetchImpl, settingsKeyboard(st));
}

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
  if (cb) {
    payload = cb.data || "";
    await tg(env, "answerCallbackQuery", { callback_query_id: cb.id }, fetchImpl);
  } else if (typeof msg?.text === "string") {
    payload = msg.text;
  } else {
    return false; // ignore photos/stickers/etc.
  }

  await maybeSweepExpired(env, fetchImpl).catch(() => null);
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

  const who = { chatId, userId: msg?.from?.id ?? cb?.from?.id };
  if (cmd === "/myid") {
    const sent = await tg(env, "sendMessage", { chat_id: chatId,
      text: `Your Telegram user ID: <code>${who.userId ?? "unknown"}</code>`,
      parse_mode: "HTML" }, fetchImpl);
    return sent?.ok === true;
  }
  if (["/admin", "/terminate", "/terminateall", "/toggle", "/setexpiry", "/limit", "/unlimit", "/resetlimits",
       "/unbanall", "/keys"].includes(cmd) || cmd.startsWith("adm:")) {
    const handled = await handleAdmin(who, env, fetchImpl, payload);
    if (handled !== null) return handled;
    // non-admin: fall through to generic reply, no hint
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
