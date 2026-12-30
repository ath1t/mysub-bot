# MySub Telegram Bot

Public Telegram bot that hands out [MySub](https://ath1t.is-a.dev/mysub/)
subscription links: all nodes, Top 100, Clash, sing-box, per-country, and
WARP — each as a main (raw.githubusercontent.com) + mirror (jsDelivr) link.
It also generates personal Cloudflare WARP configs on request: WireGuard
(`/wgcf`, wgcf-style) and MASQUE (`/usque`, usque-style, for
[usque](https://github.com/Diniboy1123/usque) /
[usque-app](https://github.com/GeorgeXie2333/usque-app)). It never proxies traffic.

Runs as a **Vercel serverless function** (`api/webhook.js`, logic in
`lib/bot.js`). No Cloudflare.

## Commands

`/start` menu · `/app` Mini App · `/sub` subscriptions ·
`/country SG` (any 2-letter code) · `/warp` WARP links for Hiddify ·
`/wgcf` generate a personal WARP WireGuard `.conf` ·
`/usque` generate WARP MASQUE `config.json` + WireGuard `.conf` · `/stats` node
counts · `/help`

## /wgcf — WARP config generator

`/wgcf` (or the 🔑 Generate WARP menu button) registers a **fresh free
Cloudflare WARP account** (wgcf-style: `POST
https://api.cloudflareclient.com/v0a5641/reg` with a locally generated
X25519 public key) and sends back a WireGuard `mysub-warp.conf` document
for WireGuard / Hiddify / sing-box. Private chat only — the file contains
a private key, so group requests are refused. The keypair is generated
per request, sent only to the requesting user, and never logged or
stored; the account token/device id are discarded, so there is no
recovery — run `/wgcf` again for a fresh config. Per-user 60s cooldown
(best-effort, in-memory per serverless instance). This uses Cloudflare's
undocumented client API (same as ViRb3/wgcf); it may rate-limit or refuse
datacenter IPs, in which case the bot replies with a retry message.

## /usque — WARP MASQUE + WireGuard config generator

`/usque` (alias `/masque`, or the 🚀 MASQUE + conf menu button)
registers a fresh free WARP account and enrolls an ECDSA P-256 key for
MASQUE (usque-style: `POST https://api.cloudflareclient.com/v0a4471/reg`,
then `PATCH /reg/{id}` with `key_type: secp256r1`,
`tunnel_type: masque`), sending back **two documents**:
`mysub-usque-config.json` (import into usque-app or rename to
`config.json` for the usque CLI) **and** `mysub-warp.conf`, a WireGuard
config from a separate fresh wgcf-style registration (one device can't
be both MASQUE and WireGuard). If one generation fails, the other file
is still sent with an error note. Private chat only; the files contain
private keys (the JSON also an **access token**), never share them.
Same per-user 60s cooldown as `/wgcf` (shared bucket, counted once per
`/usque` request), keys
generated per request, never logged or stored. Uses Cloudflare's
undocumented client API (same as usque/usque-app); may rate-limit
datacenter IPs, in which case the bot replies with a retry message.

## Mini App

The bot menu's **🚀 Open Mini App** `web_app` button opens the main
MySub site, <https://ath1t.is-a.dev/mysub/>, as the Telegram Mini App.
`public/app.html` (<https://mysub-bot.vercel.app/app.html>) is kept as a
fallback page: a lightweight mobile UI with subscription / country /
WARP copy buttons and live stats from `sub/manifest.json`, following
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
   `sub`, `country`, `warp`, `wgcf`, `usque`, `stats`, `help`; `/setdescription`.

The webhook fails closed (503) until both env vars are set, and rejects
requests without the matching `x-telegram-bot-api-secret-token` header.
Health check: `GET /api/webhook` → `{"ok":true,"service":"mysub-bot"}`.

## Develop / test

```sh
npm test          # node --test, no dependencies
npm run dev       # vercel dev (needs .env.local with the two vars)
```
