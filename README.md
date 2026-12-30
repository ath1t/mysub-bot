# MySub Telegram Bot

Public Telegram bot that hands out [MySub](https://ath1t.is-a.dev/mysub/)
subscription links: all nodes, Top 100, Clash, sing-box, per-country, and
CFWG — each as a main (raw.githubusercontent.com) + mirror (jsDelivr) link.
It also generates personal configs on request: **CFWG** (Cloudflare WARP
WireGuard `.conf` only, `/cfwg`) and **MYWG** (real MASQUE `.json` for
usque-app, a WireGuard `.conf`, **plus** a Hiddify MASQUE `.json`, `/mywg`). It never proxies traffic.

Runs as a **Vercel serverless function** (`api/webhook.js`, logic in
`lib/bot.js`). No Cloudflare.

## Commands

`/start` menu · `/app` Mini App · `/sub` subscriptions ·
`/country SG` (any 2-letter code) · `/warp` CFWG links for Hiddify ·
`/cfwg` generate a CFWG `.conf` (alias `/wgcf`) ·
`/mywg` generate MYWG MASQUE `.json` + WireGuard `.conf` + Hiddify MASQUE `.json` (aliases `/usque`, `/masque`) · `/stats` node
counts · `/help`

## /cfwg — CFWG config generator

`/cfwg` (alias `/wgcf`, or the 🔑 CFWG menu button) registers a **fresh free
Cloudflare WARP account** (wgcf-style: `POST
https://api.cloudflareclient.com/v0a5641/reg` with a locally generated
X25519 public key) and sends back the WireGuard conf as **copyable text** (tap the code
block to copy, paste into WireGuard / Hiddify / sing-box). Private chat only — it contains
a private key, so group requests are refused. The keypair is generated
per request, sent only to the requesting user, and never logged or
stored; the account token/device id are discarded, so there is no
recovery — run `/cfwg` again for a fresh config. Per-user 60s cooldown
(best-effort, in-memory per serverless instance). This uses Cloudflare's
undocumented client API (same as ViRb3/wgcf); it may rate-limit or refuse
datacenter IPs, in which case the bot replies with a retry message.

## /mywg — MYWG MASQUE + conf generator

`/mywg` (aliases `/usque`, `/masque`, or the 🚀 MYWG menu button) sends
**three copyable text messages** (tap each code block to copy) (MASQUE + Hiddify share one enrolled device; the
WireGuard `.conf` is a separate fresh account — one device can't be
both protocols):

1. **MASQUE json** — real MASQUE config (usque-style: placeholder
   registration, then ECDSA P-256 enrollment with `tunnel_type: masque`)
   for import into usque-app / usque CLI.
2. **WireGuard conf** — WireGuard config (wgcf-style) for WireGuard /
   Hiddify / sing-box.
3. **Hiddify MASQUE json** — Hiddify sing-box `masque` outbound
   (`vhttp: auto`, HTTP/3 + HTTP/2 fallback, `scanner.enabled` so it
   searches alternate endpoints/ports when `162.159.198.2:443` is
   refused) from the **same** enrolled device as message 1; requires
   **Hiddify v5.5.5+**. Format per
   hiddify.com/core/features/protocols/warp-masque/.

Private chat only; all configs contain private keys and message 1 also
an access token — never share them. Same per-user 60s cooldown as
`/cfwg` (shared bucket, counts once per `/mywg`), keys generated per
request, never logged or stored. Partial failure sends whichever config
succeeded plus an error note. Uses Cloudflare's undocumented client API
(same as Diniboy1123/usque and ViRb3/wgcf); may rate-limit datacenter
IPs, in which case the bot replies with a retry message.

## Mini App

The bot menu's **🚀 Open Mini App** `web_app` button opens the main
MySub site, <https://ath1t.is-a.dev/mysub/>, as the Telegram Mini App.
`public/app.html` (<https://mysub-bot.vercel.app/app.html>) is kept as a
fallback page: a lightweight mobile UI with subscription / country /
CFWG copy buttons and live stats from `sub/manifest.json`, following
Telegram theme params with haptics; it also works as a plain web page
outside Telegram. Optional BotFather polish: `/setmenubutton` pointing
at <https://ath1t.is-a.dev/mysub/>.

## Deploy on Vercel

1. Create the bot with [@BotFather](https://t.me/BotFather) (`/newbot`) and
   keep the token private — never paste it in chat or commit it.
2. Import this repo in [Vercel](https://vercel.com/new) (framework preset:
   Other, no build command), or from the CLI:

   ```sh
   cd mysub-bot
   npx vercel --prod
   ```

3. Set environment variables in Vercel → Project → Settings →
   Environment Variables (Production), then redeploy:

   | Name | Value |
   |---|---|
   | `BOT_TOKEN` | token from BotFather |
   | `WEBHOOK_SECRET` | long random string, e.g. `openssl rand -hex 32` |

   CLI alternative: `npx vercel env add BOT_TOKEN production` (and same for
   `WEBHOOK_SECRET`), then `npx vercel --prod`.
4. Point Telegram at the webhook (replace placeholders locally, don't share):

   ```sh
   curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
     -d url="https://<your-project>.vercel.app/api/webhook" \
     -d secret_token="<WEBHOOK_SECRET>" \
     -d 'allowed_updates=["message","callback_query"]'
   ```

5. Optional BotFather polish: `/setcommands` with
   `sub`, `country`, `warp`, `cfwg`, `mywg`, `stats`, `help`; `/setdescription`.

The webhook fails closed (503) until both env vars are set, and rejects
requests without the matching `x-telegram-bot-api-secret-token` header.
Health check: `GET /api/webhook` → `{"ok":true,"service":"mysub-bot"}`.

## Develop / test

```sh
npm test          # node --test, no dependencies
npm run dev       # vercel dev (needs .env.local with the two vars)
```
