// MySub Telegram bot — subscription links published by ath1t/mysub, plus
// /mywg + /fpwg: 2 copyable blocks each — 1 Amnezia vpn:// key
// (Thio's own Amnezia Free key renamed MYWGxx/FPWGxx, set once via
// /setamnezia) + 1 Hiddify MASQUE paste. Never proxies traffic.

import { generateUsqueAccount, buildHiddifyPaste } from "./usque.js";
import { fetchFreeportMasqueEdges } from "./freeport.js";
import { getAmneziaKey, setAmneziaKey, clearAmneziaKey, renameAmneziaKey } from "./amnezia.js";
import { fetchAmneziaGatewayKey } from "./amnezia-gateway.js";
import { PROBE_URL, getPhoneEdges } from "./probe.js";
import { checkDurableLimit, checkCooldown, GLOBAL_PER_HOUR, USER_PER_DAY } from "./ratelimit.js";
import { isAdmin, recordIssuance, generationGate, adminStats, listRecent,
  getIssuance, setUserBan, terminateIssuance, terminateAll, setService,
  resetLimits, unbanAll, registryConfigured, SERVICES, deleteCloudflareDevice,
  setExpiryDays, encryptionConfigured, maybeSweepExpired,
  setIssuanceLimit, extendIssuance, allocateIssuanceName, issuanceLabel,
  deleteIssuance, countDeadIssuances, deleteDeadIssuances,
  ISSUANCE_NAME_RE, getServerSettings, setServerSetting,
  resetServerSettings, setPendingEdit, getPendingEdit, clearPendingEdit,
  setIssuanceEndpoint, attachCopyBlocks, getCopyBlocks } from "./admin.js";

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
const urlBtn = (text, url) => ({ text, url });
const webAppBtn = (text, url) => ({ text, web_app: { url } });

// UX (ui_ux_pro_max: progressive disclosure, <=5 primary actions,
// predictable back nav; hallmark: subtraction, no decorative clutter).
// Home = the 4 things Thio actually does. Everything else lives one
// level down in "More". Max 2 buttons per row, everywhere.
export function mainMenu() {
  return { inline_keyboard: [
    [btn("🚀 Generate MYWG", "mywg", "primary"), webAppBtn("🛰 Generate FPWG", PROBE_URL)],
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

export function helpMessage() {
  return {
    text:
      "<b>Help</b>\n\n" +
      "<b>1 · Generate</b>\n" +
      "/mywg — 2 copies: Amnezia + Hiddify\n" +
      "/fpwg — 2 copies: Amnezia + Hiddify\n\n" +
      "<b>2 · Import</b>\n" +
      "Tap the code block to copy. Amnezia vpn:// key → AmneziaVPN app → + → Paste; Hiddify copy → Add profile → Clipboard.\n\n" +
      "<b>3 · Manage</b>\n" +
      "/keys — re-copy, limit, terminate or delete\n" +
      "/admin — stats, settings, server\n" +
      "/setamnezia &lt;vpn://key&gt; · /clearamnezia — your Amnezia key\n\n" +
      "<b>Links</b>  /sub · /country SG · /stats\n" +
      "<i>Private bot. Treat every key like a password.</i>",
    reply_markup: { inline_keyboard: [backRow("more")] },
  };
}

export function startMessage() {
  return {
    text: "<b>MySub</b>\nAmnezia + Hiddify keys.\n\n<i>MYWG: 2 copies · FPWG: 2 copies</i>",
    reply_markup: mainMenu(),
  };
}

export function fpwgOfferMessage() {
  return {
    text: "<b>🛰 FPWG</b>\nProbe edges from your phone first (~15s), then keys use your fastest edges.\n<i>Skipped/failed probe = Freeport edges.</i>",
    reply_markup: { inline_keyboard: [
      [webAppBtn("📱 Probe + generate", PROBE_URL)],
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
export async function route(payload, fetchImpl = fetch) {
  const [cmd, arg] = String(payload || "").trim().split(/\s+/, 2);
  const c = cmd.toLowerCase().replace(/@\w+$/, "");
  if (c === "/start" || c === "menu" || c === "/app") return startMessage();
  if (c === "more") return moreMessage();
  if (c === "/help" || c === "help") return helpMessage();
  if (c === "/sub" || c === "/subscription" || c === "sub") return subscriptionMessage();
  if (c === "/country" || c === "country") return arg ? countryMessage(arg) : countryMenu();
  if (c.startsWith("cc:")) return countryMessage(c.slice(3));
  if (c === "/cfwg" || c === "/wgcf" || c === "cfwg" || c === "wgcf") return {
    text: "CFWG was removed — use 🚀 Generate MYWG (/mywg): Amnezia + Hiddify copies.",
    reply_markup: mainMenu(),
  };
  if (c === "/fpwg" || c === "fpwg") return {
    text: "🛰 Send /fpwg in a private chat to generate.",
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
  const out = await call(body).catch(() => ({ ok: false }));
  // Graceful fallback: if the API rejects styled buttons, resend the
  // same message unstyled (rejected = nothing was sent, safe retry).
  if (out?.ok !== true && hasButtonStyles(body?.reply_markup)) {
    return call({ ...body, reply_markup: stripButtonStyles(body.reply_markup) })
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

async function sendCode(env, chatId, label, content, fetchImpl) {
  const sent = await tg(env, "sendMessage", {
    chat_id: chatId, text: codeMessage(label, content), parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[btn("🏠 Home", "menu")]] },
  }, fetchImpl).catch(() => ({ ok: false }));
  return sent?.ok === true;
}

async function sendText(env, chatId, text, fetchImpl) {
  const sent = await tg(env, "sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML",
    disable_web_page_preview: true, reply_markup: mainMenu(),
  }, fetchImpl);
  return sent?.ok === true;
}

/** MYWG + FPWG: 2 copyable blocks each (Amnezia + Hiddify). No files.
 * private chat only. Partial failure: send whichever copy landed
 * plus a clear error note; record once if any copy delivered. */
export async function handleUsque({ chatId, chatType, userId, isBot }, env, fetchImpl = fetch, kind = "mywg", opts = {}) {
  const FP = kind === "fpwg";
  const LABEL = FP ? "FPWG" : "MYWG";
  if (isBot) return false;
  if (chatType !== "private") {
    return sendText(env, chatId,
      `🚀 For your security, ${LABEL} configs are only generated in a private chat — ` +
      `the configs contain private keys. DM me /${kind} directly.`, fetchImpl);
  }
  const admin = isAdmin(userId, env);
  const gate = await generationGate(env, "mywg", userId, fetchImpl);
  if (!admin && !gate.ok) return sendText(env, chatId, gate.reason === "banned"
    ? "⛔ Generation is disabled for your account." : gate.reason === "off"
    ? `🛠 ${LABEL} generation is temporarily off. Try again later.`
    : "⏳ Generation is unavailable right now. Please try again later.", fetchImpl);
  const wait = admin ? 0 : checkCooldown(userId);
  if (wait > 0) {
    return sendText(env, chatId,
      `⏳ Please wait ${wait}s before generating another ${LABEL} config.`, fetchImpl);
  }
  const limit = admin ? { ok: true } : await checkDurableLimit(userId, 1, env, fetchImpl);
  if (!limit.ok) {
    return sendText(env, chatId, limit.reason === "user"
      ? "⏳ Daily limit reached for your account. Please try again tomorrow."
      : "⏳ Generation is busy right now (global limit). Please try again later.", fetchImpl);
  }
  await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" }, fetchImpl)
    .catch(() => null);
  const server = await serverForGeneration(env, fetchImpl);
  // FPWG Hiddify: Freeport edge-board best MASQUE edges, used
  // verbatim (unmodified); API down -> default MASQUE fallback.
  // Amnezia block is Thio's own Amnezia Free key renamed (below),
  // so no WG edge is needed for it.
  let fpEdges = null, edgeSource = "Freeport (unmodified)";
  if (FP) {
    const phone = opts.phoneEdges ||
      await getPhoneEdges(env, userId, fetchImpl).catch(() => null);
    if (phone?.masque) {
      fpEdges = phone.masque;
      edgeSource = "your phone probe";
    } else {
      fpEdges = await fetchFreeportMasqueEdges(fetchImpl).catch(() => null);
    }
    if (fpEdges) server.freeport = fpEdges;
  }
  // 1/2 Amnezia: stored Amnezia Free key renamed MYWGxx/FPWGxx.
  // 2/2 Hiddify: fresh MASQUE account (proven on Thio's ISP).
  const [masqueR, amneziaStored] = await Promise.all([
    generateUsqueAccount(fetchImpl).then((v) => ({ ok: true, v }),
      () => ({ ok: false })),
    getAmneziaKey(env, fetchImpl).catch(() => null),
  ]);
  const masque = masqueR.ok ? masqueR.v : null;
  if (!masque && !amneziaStored) {
    return sendText(env, chatId,
      `⚠️ ${LABEL} generation failed right now (Cloudflare may be rate-limiting). ` +
      `Please try /${kind} again in a few minutes.`, fetchImpl);
  }
  const warn = "<i>⚠️ PRIVATE KEY — do not share.</i>";
  const total = 2;
  let sentAny = false, sentAll = true;
  const warnings = [];
  // Record BEFORE delivery (P1b): a key is never sent unrecorded.
  // If recording fails, the Cloudflare device (MASQUE) is deleted
  // and the key withheld. Amnezia has no per-key device (shared
  // credential), so it is simply withheld. No registry configured
  // = legacy unrecorded delivery, and no expiry is claimed.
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
  // Deliveries are recorded first, then sent in order. Both pair
  // records each carry BOTH copy blocks (encrypted), so 📋 Re-copy
  // from either key re-sends Amnezia + Hiddify blocks.
  const deliveries = [];
  {
    const amzName = await allocateIssuanceName(env, FP ? "fpwg-wg" : "mywg-wg", fetchImpl);
    const displayName = amzName || LABEL;
    // Direct gateway API first (needs AMNEZIA_GATEWAY_PUBLIC_KEY_PEM
    // env; key is CI secret upstream), renamed key fallback.
    const gatewayKey = amneziaStored
      ? await fetchAmneziaGatewayKey(env, amneziaStored, displayName, fetchImpl)
          .catch(() => null) : null;
    const renamed = gatewayKey ||
      (amneziaStored ? renameAmneziaKey(amneziaStored, displayName) : null);
    const amneziaBlock = renamed ||
      "Amnezia key not set.\nSend /setamnezia <vpn://key> to this bot once, then regenerate.";
    const rec = await recordFirst({ type: FP ? "fpwg-wg" : "mywg-wg", name: amzName,
      account: null,
      endpoint: gatewayKey ? "amnezia gateway api" : renamed ? "amnezia-free (renamed)" : "amnezia not set",
      label: `${LABEL} Amnezia`,
      copyBlocks: [{ kind: "wg", content: amneziaBlock }] });
    if (!rec.ok) sentAll = false;
    else deliveries.push({ rec, block: { kind: "wg", content: amneziaBlock },
      labelHtml: `<b>🛡 1/${total} ${escapeHtml(rec.name || LABEL)} Amnezia</b>\n` +
        (renamed
          ? "Copy → AmneziaVPN app → + → Paste key. Name auto-set.\n" +
            (gatewayKey ? "<i>Fresh config from Amnezia gateway API.</i>\n" : "<i>Your Amnezia Free key, renamed. Delete/ban/expiry here does NOT revoke Amnezia access.</i>\n")
          : "⚠️ Amnezia key not set yet — send <code>/setamnezia &lt;vpn://key&gt;</code> once, then regenerate for the AmneziaVPN app key.\n") +
        warn,
      warnName: rec.name || rec.id, warnLabel: `${LABEL} Amnezia` });
  }
  if (masque) {
    const hidName = await allocateIssuanceName(env, FP ? "fpwg" : "mywg-hiddify", fetchImpl);
    const fallbackName = LABEL;
    let paste = null;
    try {
      // Build first: an invalid custom endpoint (P1e) must refuse
      // delivery before anything is recorded or sent.
      paste = buildHiddifyPaste(JSON.parse(masque.config),
        hidName || fallbackName, server);
    } catch (e) {
      await discard(masque.account, FP ? "FPWG MASQUE" : "MYWG",
        e?.message || "config build failed");
      sentAll = false;
    }
    if (paste) {
      const rec = await recordFirst({ type: FP ? "fpwg" : "mywg-hiddify",
        name: hidName, account: masque.account,
        endpoint: FP && fpEdges ? `${edgeSource} ${fpEdges.h3?.addr || ""}:${fpEdges.h3?.port || ""}` : "masque",
        label: FP ? "FPWG MASQUE" : "MYWG",
        copyBlocks: [{ kind: "masque", content: paste }] });
      if (!rec.ok) sentAll = false;
      else {
        const name = rec.name && rec.name !== "?" ? rec.name : fallbackName;
        if (name !== (hidName || fallbackName)) {
          try { paste = buildHiddifyPaste(JSON.parse(masque.config), name, server); }
          catch { /* keep first paste; caption name still recorded name */ }
        }
        deliveries.push({ rec, block: { kind: "masque", content: paste },
          labelHtml: `<b>📱 2/${total} ${escapeHtml(name)} Hiddify</b>${rec.expiryLine}\n` +
            "Copy → Hiddify → Add profile → Clipboard. Name auto-set.\n" + warn +
            (FP ? `\n<i>Edge by ${edgeSource}.</i>` : ""),
          warnName: name, warnLabel: FP ? "FPWG MASQUE" : "MYWG" });
      }
    }
  } else sentAll = false;
  // Sync encrypted re-copy blocks to the exact delivered content
  // (final paste after any rename; pair shares both blocks).
  const finalBlocks = deliveries.map((d) => d.block);
  for (const d of deliveries) {
    if (d.rec.recorded && d.rec.id)
      await attachCopyBlocks(env, d.rec.id, finalBlocks, fetchImpl).catch(() => false);
  }
  for (const d of deliveries) {
    const sent = await sendCode(env, chatId, d.labelHtml, d.block.content, fetchImpl);
    if (sent) sentAny = true;
    else {
      sentAll = false;
      if (d.rec.recorded) warnings.push(
        `⚠️ ${d.warnLabel} couldn't be sent; <code>${escapeHtml(d.warnName)}</code> ` +
        "is recorded in My Keys — 📋 Re-copy it there, or delete if unused.");
    }
  }
  if (sentAll && sentAny) return true;
  if (sentAny) {
    await sendText(env, chatId,
      (warnings.length ? warnings.join("\n") + "\n" : "") +
      "⚠️ One copy couldn't be sent — the config above is ready to use.", fetchImpl);
    return true;
  }
  return sendText(env, chatId,
    warnings.length ? warnings.join("\n")
      : `⚠️ Couldn't send the config. Please run /${kind} again for a fresh one.`,
    fetchImpl);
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
  : [btn(r.copy ? "📋 Re-copy" : "📋 Re-copy (unavailable)", `adm:recopy:${r.id}`,
      r.copy ? "primary" : undefined)];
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
  if (c === "/setamnezia" || c === "/clearamnezia") {
    if (c === "/clearamnezia") {
      const ok = await clearAmneziaKey(env, fetchImpl);
      return reply(ok
        ? "🛡 Amnezia key removed. MYWG/FPWG Amnezia block will show setup placeholder until /setamnezia."
        : "⚠️ Clear failed (registry unavailable).");
    }
    // Key arrives as arg; never echoed/logged. Delete the command
    // message best-effort so the credential leaves chat history.
    let r;
    try { r = await setAmneziaKey(env, arg || "", fetchImpl); }
    catch { r = { ok: false, reason: "unavailable" }; }
    if (r.ok && messageId) await tg(env, "deleteMessage",
      { chat_id: chatId, message_id: messageId }, fetchImpl).catch(() => null);
    return reply(r.ok
      ? "🛡 Amnezia key saved (encrypted). Generate /mywg — 1/2 will be your key renamed MYWGxx.\n<i>Delete your /setamnezia message if it is still visible.</i>"
      : r.reason === "invalid"
      ? "⚠️ Invalid Amnezia key. Usage: <code>/setamnezia &lt;vpn://key&gt;</code> (Amnezia Free key with api_config + auth_data)."
      : r.reason === "unconfigured"
      ? "⚠️ Cannot store: registry/encryption key unset in Vercel."
      : "⚠️ Save failed (registry unavailable). Try again.");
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
        `User      ${item.banned ? "👤🚫 banned" : "not banned"}\n\n` + TERMINATE_NOTE, fetchImpl,
        issDetailKeyboard(item));
    }
    if (action === "recopy") {
      const r = await getCopyBlocks(env, id, fetchImpl);
      if (!r.ok) return reply(
        r.reason === "unavailable"
          ? `📋 Re-copy unavailable for <code>${escapeHtml(issuanceLabel(item))}</code> — ` +
            "generated before re-copy storage (or encryption key was unset). Generate a new key."
          : r.reason === "not-active"
          ? `📋 Re-copy unavailable — <code>${escapeHtml(issuanceLabel(item))}</code> is ${escapeHtml(item.status)}.`
          : `⚠️ Re-copy failed: ${r.reason}.`, fetchImpl,
        { inline_keyboard: [backToKeys] });
      const name = issuanceLabel(r.item);
      let sent = 0;
      for (let i = 0; i < r.blocks.length; i++) {
        const b = r.blocks[i];
        const ok = await sendCode(env, chatId,
          `<b>📋 ${i + 1}/${r.blocks.length} ${escapeHtml(name)}${b.kind === "wg" ? " Amnezia" : " Hiddify"}</b>\n` +
          (b.kind === "wg"
            ? "Copy → AmneziaVPN app → + → Paste key. Name auto-set. Delete/ban here does NOT revoke Amnezia access.\n"
            : "Copy → Hiddify → Add profile → Clipboard. Name auto-set.\n") +
          "<i>⚠️ PRIVATE KEY — do not share.</i>",
          b.content, fetchImpl);
        if (ok) sent++;
      }
      return sent === r.blocks.length
        ? reply(`📋 Re-copied <code>${escapeHtml(name)}</code> — ${sent} block(s) sent above.`,
            fetchImpl, { inline_keyboard: [backToKeys] })
        : reply(`⚠️ Re-copy sent ${sent}/${r.blocks.length} block(s) — try again.`,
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
  const listCb = c.match(/^adm:list(?::(\d+))?$/);
  if (listCb || c === "/keys") {
    const page = Math.max(0, Number(listCb?.[1] || 0));
    const PAGE = 5;
    const fetched = await listRecent(env, fetchImpl, PAGE + 1, page * PAGE);
    if (!fetched) return reply( "⚠️ Registry unavailable.");
    if (!fetched.length && page === 0) return reply(
      "<b>My Keys</b>\n\nNo keys yet.\nGenerate your first MYWG key.", fetchImpl,
      { inline_keyboard: [[btn("🚀 Generate MYWG", "mywg", "primary")],
        [btn("🏠 Home", "menu")]] });
    if (!fetched.length) return reply(
      "<b>My Keys</b>\n\nNo more keys on this page.", fetchImpl,
      { inline_keyboard: [[btn("‹ Previous", `adm:list:${page - 1}`), btn("🛠 Admin", "adm:home")]] });
    const rows = fetched.slice(0, PAGE);
    const nav = [];
    if (page > 0) nav.push(btn("‹ Previous", `adm:list:${page - 1}`));
    if (fetched.length > PAGE) nav.push(btn("Next ›", `adm:list:${page + 1}`));
    return reply(
      `<b>My Keys</b> · page ${page + 1}\n<i>Tap a name to manage it.</i>\n\n${rows.map(issLine).join("\n\n")}`,
      fetchImpl, { inline_keyboard: [...rows.map(issButtons),
        ...(nav.length ? [nav] : []), [btn("🛠 Admin", "adm:home"), btn("🏠 Home", "menu")]] });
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
  if (c === "adm:stats") {
    return reply(
      "<b>📊 Stats</b>\n\n" +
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
    "<b>🛠 Admin panel</b>\n\n" +
    `Active keys <b>${st.active}</b> · today <b>${st.today}</b> · expiring ≤7d <b>${st.expiringSoon}</b>${warn}`,
    fetchImpl, adminMenu());
}

const toastFor = (payload) => {
  const c = String(payload || "");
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
    payload = msg.web_app_data.data; // Mini App sendData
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
          ? `✓ <b>${escapeHtml(issuanceLabel(r.item))}</b> endpoint → <code>${escapeHtml(r.endpoint)}</code>\n<i>Registry only — regenerate MYWG for a key using it.</i>`
          : `⚠️ Invalid endpoint: ${escapeHtml(r.error)}. Try again from the key detail.`,
          fetchImpl, { inline_keyboard: [backToKeys] });
      }
      const r = await setServerSetting(env, pending, value, fetchImpl);
      if (!r.ok) {
        await setPendingEdit(env, senderId, pending, fetchImpl); // retry
        return adminReply(env, chatId,
          `⚠️ Invalid value: ${escapeHtml(r.error)}. Send again, or /cancel.`,
          fetchImpl, { inline_keyboard: [[btn("Cancel", "adm:srv:cancel", "danger")]] });
      }
      const view = serverEditorMessage(await getServerSettings(env, fetchImpl));
      return adminReply(env, chatId, `✓ Saved.\n\n${view.text}`, fetchImpl, view.reply_markup);
    }
  }
  if (!cb && payload.trim().toLowerCase() === "/cancel") {
    await clearPendingEdit(env, senderId, fetchImpl);
    return sendText(env, chatId, "❌ Edit cancelled.", fetchImpl);
  }

  const cmd = String(payload).trim().split(/\s+/, 1)[0].toLowerCase().replace(/@\w+$/, "");
  const loading = async (label) => { if (ui) await tg(env, "editMessageText",
    { chat_id: chatId, message_id: ui.messageId, text: `⏳ <b>${label}</b>\nGenerating fresh key…`,
      parse_mode: "HTML" }, fetchImpl).catch(() => null); };
  const doneLoading = async (label, ok) => { if (ui) await tg(env, "editMessageText",
    { chat_id: chatId, message_id: ui.messageId,
      text: ok ? `✅ <b>${label}</b> ready — see below.` : `⚠️ <b>${label}</b> failed — try again.`,
      parse_mode: "HTML", reply_markup: mainMenu() }, fetchImpl).catch(() => null); };
  if (cmd === "/fpwg" || cmd === "fpwg") {
    const offer = fpwgOfferMessage();
    if (ui) {
      const edited = await tg(env, "editMessageText", { chat_id: chatId,
        message_id: ui.messageId, text: offer.text, parse_mode: "HTML",
        reply_markup: offer.reply_markup }, fetchImpl);
      if (edited?.ok === true) return true;
    }
    const sent = await tg(env, "sendMessage", { chat_id: chatId, text: offer.text,
      parse_mode: "HTML", reply_markup: offer.reply_markup }, fetchImpl);
    return sent?.ok === true;
  }
  if (cmd === "fpwg-now") {
    await loading("FPWG");
    const ok = await handleUsque({
      chatId,
      chatType: msg?.chat?.type ?? cb?.message?.chat?.type,
      userId: msg?.from?.id ?? cb?.from?.id,
      isBot: (msg?.from?.is_bot ?? cb?.from?.is_bot) === true,
    }, env, fetchImpl, "fpwg");
    await doneLoading("FPWG", ok);
    return ok;
  }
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
  const who = { chatId, userId: msg?.from?.id ?? cb?.from?.id, messageId: msg?.message_id };
  if (cmd === "/myid") {
    const sent = await tg(env, "sendMessage", { chat_id: chatId,
      text: `Your Telegram user ID: <code>${who.userId ?? "unknown"}</code>`,
      parse_mode: "HTML" }, fetchImpl);
    return sent?.ok === true;
  }
  if (["/admin", "/terminate", "/terminateall", "/toggle", "/setexpiry", "/limit", "/unlimit", "/resetlimits",
       "/unbanall", "/keys", "/delete", "/server", "/recopy", "/setamnezia", "/clearamnezia"].includes(cmd) || cmd.startsWith("adm:")) {
    const handled = await handleAdmin(who, env, fetchImpl, payload, ui);
    if (handled !== null) return handled;
    // non-admin: fall through to generic reply, no hint
  }
  await maybeSweepExpired(env, fetchImpl).catch(() => null);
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
