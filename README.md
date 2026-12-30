# MySub Telegram Bot

**Private, admin-only** Telegram bot (usable only by `ADMIN_IDS`; everyone else is silently ignored, fail-closed if unset; admin generation is unlimited — no cooldown/caps/ban/toggle limits) that hands out [MySub](https://ath1t.is-a.dev/mysub/)
subscription links: all nodes, Top 100, Clash, sing-box, per-country, and
CFWG — each as a main (raw.githubusercontent.com) + mirror (jsDelivr) link.
It also generates personal configs on request: **CFWG** (Cloudflare WARP
WireGuard `.conf` only, `/cfwg`) and **MYWG** (**MYWG conf**
**plus** **MYWG Hiddify**, `/mywg`). It never proxies traffic.

Runs as a **Vercel serverless function** (`api/webhook.js`, logic in
`lib/bot.js`). No Cloudflare.

## Commands

`/start` menu · `/app` Mini App · `/sub` subscriptions ·
`/country SG` (any 2-letter code) · `/warp` CFWG links for Hiddify ·
`/cfwg` generate a CFWG `.conf` (alias `/wgcf`) ·
`/mywg` generate MYWG conf + MYWG Hiddify (aliases `/usque`, `/masque`) · `/stats` node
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
recovery — run `/cfwg` again for a fresh config. Per-user 60s cooldown (in-memory) plus, when
`UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` (or Vercel KV
`KV_REST_API_URL`/`KV_REST_API_TOKEN`) are set, a durable global
counter: 30 registrations/hour total, 10/day per user (CFWG counts
1, MYWG counts 2), fail-closed if Redis is unreachable. Without
those env vars only the per-instance in-memory cap applies. This uses Cloudflare's
undocumented client API (same as ViRb3/wgcf); it may rate-limit or refuse
datacenter IPs, in which case the bot replies with a retry message.

## /mywg — MYWG conf + MYWG Hiddify generator

`/mywg` (aliases `/usque`, `/masque`, or the 🚀 MYWG menu button) sends
**MYWG conf as copyable text + MYWG Hiddify as a document file** (the
WireGuard `.conf` is a separate fresh account from the MASQUE device —
one device can't be both protocols):

1. **MYWG conf** — WireGuard config (wgcf-style) code block for
   WireGuard / Hiddify / sing-box.
2. **MYWG Hiddify** — `MYWG Hiddify.json` document: sing-box `masque`
   outbound (enrolled device, `vhttp: "auto"` HTTP/3 + HTTP/2
   fallback, scanner on so it searches alternate endpoints/ports when
   `162.159.198.2:443` is refused); save/open the file and import into
   Hiddify as a profile; requires **Hiddify v5.5.5+**. File delivery is
   deliberate: this shape imported on-device (5.9.15) and reached
   connect stage, while every Telegram copy-paste variant (outbound
   JSON, warp-endpoint JSON, `masque://` link) failed in
   SingboxParser. MASQUE enrollment (usque-style ECDSA P-256) is
   internal; access token dropped.

Private chat only; all configs contain private keys — never share them. Same per-user 60s cooldown as
`/cfwg` (shared bucket, counts once per `/mywg`), keys generated per
request, never logged or stored. Partial failure sends whichever config
succeeded plus an error note. Uses Cloudflare's undocumented client API
(same as Diniboy1123/usque and ViRb3/wgcf); may rate-limit datacenter
IPs, in which case the bot replies with a retry message.

## Mini App

Home menu: Generate CFWG · Generate MYWG · My Keys · Admin · More
(subscriptions/country/links/stats/help). The **📱 Mini App** button in More opens the main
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
| `ADMIN_IDS` | comma-separated Telegram user IDs allowed into `/admin` (get yours via `/myid`); unset = panel locked for everyone |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST (rate limits + admin registry) |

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

## Credits

Optional freeport best-edge mode uses the freeport edge board
(<https://freeport-edge-board.freeport-mhd.workers.dev/v1/edges>):
returned endpoints are validated against Cloudflare WARP ranges,
cached 15 minutes, with `engage.cloudflareclient.com:2408` fallback.
It is opt-in only — default endpoint is fixed engage.

**Own edge scanner** (🔍 Scan edges in Server editor, or
`/scanedges`): no freeport dependency. The bot TCP-probes WARP
candidates (162.159.192-195.x, 188.114.96-99.x samples,
engage.cloudflareclient.com, MASQUE 162.159.198.1/2 on 443/8443)
from the Vercel function, ranks by latency, stores top results +
timestamp in Redis, shows top 10, and daily Cron rescans.
Endpoint mode **🏆 My best edge** uses the best scanned WG edge
(`ip:2408`), falling back to engage if the scan is stale (>36h)
or empty. Honest limit: TCP latency from Vercel is a proxy signal
only — a UDP WireGuard handshake can't be probed serverless, and
Vercel's path is not the user's ISP path.

**Phone probe** (📱 Phone probe in Server editor): Mini App
(`public/probe.html`) measures WARP endpoint reachability/latency
from the admin's own phone/network (fetch timing, animated
progress, ranked results) and posts them to `/api/probe` with
Telegram initData (HMAC-validated, admin-only; copy-paste
`/phoneprobe <json>` fallback). Endpoint mode **📱 Phone best**
uses the best phone-probed WG edge (`ip:2408`, also seeds Hiddify
MASQUE endpoints), falling back to engage if stale (>7d)/empty.
Honest limit: TCP/TLS timing from a web page is a proxy signal —
the UDP WireGuard handshake itself can't be tested in a browser.

## Admin panel (`/admin`)

Admin-only (Telegram user IDs in `ADMIN_IDS`, fail-closed when unset;
non-admins get the generic reply, no hint). Send `/myid` to the bot to
get your ID, set `ADMIN_IDS` in Vercel Production env, redeploy.

Every CFWG/MYWG issuance gets a **unique name** — `MYWG01AA`,
`CFWG01AB` (`<TYPE><seq ≥2 digits, grows past 99><2 random letters>`,
per-type Redis counter, MYWG conf + Hiddify share the MYWG counter).
The name is in the generation caption, conf comment (`# MYWG01AA`),
Hiddify profile-title/tag/filename (`MYWG01AA.json`), `/keys`
list/detail, and commands accept name or ID: `/keys MYWG01AA`,
`/terminate MYWG01AA`, `/limit MYWG01AA 7`, `/unlimit MYWG01AA`.
Pre-naming issuances are backfilled on `/keys` list. Every issuance
is recorded in Upstash Redis: name, random ID,
type, timestamp, HMAC-hashed user ID, endpoint, status, expiry —
**never** private keys. Panel: stats (today/total,
active/terminated/expired, expiring ≤7d, registrations this hour),
My Keys list (`/keys`, 5 per page with ‹ › pagination — ℹ️ detail +
🛑 terminate per row; 👤 ban / 🔓 unban in detail, one by one).
Admin panel is grouped: My Keys · Stats · Settings. Detail view = **full per-key control**: ⏳ limit
1/7/30/90 days, ♾️ unlimited (clears expiry), 🔄 extend +30d,
🚫 expire now (confirm; deletes device, no reissue ban) — or commands
`/limit <name|id> <days|unlimited>` and `/unlimit <name|id>`.
**Delete completely** (detail 🗑 button or `/delete <name|id>`, confirm
required): deletes the Cloudflare device if credentials are retained,
then removes the registry record, name index and stats — irreversible,
no reissue ban. Distinct from terminate (record kept, user banned) and
expire-now (record kept, no ban). Settings danger zone:
🗑 Delete terminated/expired — bulk cleanup of dead records with
confirm + count; active keys untouched. `/admin` settings
view shows default expiry, service toggles and limits with inline
buttons: flip `global|cfwg|mywg|freeport` on/off, set default expiry
never/7/30/90d. Also `/terminate <name|id>`, `/terminateall yes`, `/toggle
global|cfwg|mywg|freeport on|off`, `/setexpiry <days>` (0 = never,
default 30, new issuances), rate-limit reset, unban-all. Admin is
never blocked by ban/cooldown/caps/toggles (generation unlimited);
toggles/limits apply to non-admins only (bot is admin-only anyway).

**Real expiry / terminate-delete:** to delete a device after its
expiry (or on terminate), the Cloudflare account ID + access token
are retained **only as AES-256-GCM ciphertext** in Redis, encrypted
with `REGISTRY_ENCRYPTION_KEY` (32-byte base64, Vercel Production env
only — never in Redis/logs, decrypted only for the DELETE call,
ciphertext wiped after). Daily Vercel Cron (`/api/cron-expire`,
optional `CRON_SECRET`) plus a throttled opportunistic sweep delete
expired devices; expiry does not ban reissue, manual terminate does.
If `REGISTRY_ENCRYPTION_KEY` is unset, expiry is inactive and
terminate is soft-only (registry revoke + reissue ban) — the panel
warns. Issuances from before this feature have no retained
credentials and stay soft-only. Risk accepted by owner: Redis +
encryption-key leak together would expose retained account tokens.

**Interactive UX + Server editor:** button navigation edits the same
message in place (`editMessageText`, fallback to send), callback
toasts confirm actions, generation shows a ⏳ loading state then ✅
done (configs still arrive as new copyable/file messages), keys
pagination/toggles/confirms update in place. Admin **Server editor**
(Settings → 🖥 Server editor, or `/server`): endpoint mode
(fixed engage / 🏆 My best edge / 📱 Phone best / freeport best / custom host:port), custom endpoint,
port override, DNS, MTU, PersistentKeepalive, AllowedIPs
(IPv4 / IPv4+IPv6), Hiddify scanner on/off, vhttp auto/h3/h2 —
buttons + validated text-input flow (send value as next message,
`/cancel` aborts, invalid values retry), stored in Redis, applied to
**new** CFWG/MYWG generation only, ♻️ reset-to-defaults included.
Per-key ✏️ Edit endpoint updates the registry endpoint only — a
delivered conf cannot change; regenerate for a conf using it.
