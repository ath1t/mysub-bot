// MySub Telegram bot — link directory only. It never proxies traffic;
// it hands out subscription URLs published by ath1t/mysub.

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
      [btn("🌀 WARP", "warp"), btn("📊 Stats", "stats")],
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
      "/warp — WARP for Hiddify\n" +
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
      "all nodes, by country, or WARP.",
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
