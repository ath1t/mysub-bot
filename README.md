# MySub Telegram Bot

**Open** Telegram bot: admin (`ADMIN_IDS`) unlimited + admin panel;
non-admins have **limited access only**: generate **1 key per month
(30 days)** — the combined MYWG+FPWG generation counts as the one, durable Redis claim,
fail-closed without Redis, next-allowed date shown — and
their own keys (view/re-copy). Separate keyboards by role: admin sees
admin buttons, non-admin sees only user buttons (no Admin/More/stats/
Mini App). Any stale admin-related button/command only warns
"Only admin has access" — no panel or data. Fail-closed
if `ADMIN_IDS` unset. Admin generation is unlimited — no
cooldown/caps/ban/toggle limits that
hands out [MySub](https://ath1t.is-a.dev/mysub/) subscription links:
all nodes, Top 100, Clash, sing-box and per-country — each as a main
(raw.githubusercontent.com) + mirror (jsDelivr) link. It also
generates **MYWG + FPWG together in one tab** (`/mywg` or `/fpwg`) —
1 personal subscription link serving Hiddify multi-profile MASQUE
paste (MYWGxx + FPWGxx) + Shadowrocket 2 `wg://` lines (`?format=sr`).
FPWG uses device-probe/Freeport edges, MYWG default endpoints. Every flow
morphs ONE tab message (link/re-copy/admin/keys/probe/
warnings/alerts) and deletes tracked previous bot messages — clean, 1 tab. `/cfwg`
replies with a redirect to `/mywg`. Old WireGuard issuances remain
in the registry and stay manageable/deletable in `/keys`. It never
proxies traffic.

Runs as a **Vercel serverless function** (`api/webhook.js`, logic in
`lib/bot.js`). No Cloudflare.

## Keys

1 key per subscription: one `SUBxx` record containing MYWG (MASQUE) + FPWG (Freeport) profiles; expiry/revoke/re-copy act on the whole subscription. Subscription details shown in the app (Home + key detail): **one subscription, no device limit, no data limit, time limited only**.

## Chat = launcher only

All control in the Mini App (Thio 2027-01-01): any chat message or
stale button only renders "Hello, use the App" with no inline
buttons. Generate/probe,
keys, admin and settings live in the app behind
signed Telegram `initData`. Non-admin admin taps warn only
"Only admin has access".

## /mywg — MYWG (1 subscription link: Hiddify MASQUE + Shadowrocket)

`/mywg` (aliases `/usque`, `/masque`, or the 🚀 MYWG menu button)
sends exactly **2 copyable blocks** (no files): **1/2** a fresh
unique MASQUE account as Hiddify subscription text
(`#profile-title: base64:<name>` + `masque://…#<name>`); tap to
copy → Hiddify Add profile → Clipboard, name auto-set (`MYWGxx`).
Hiddify v5.5.5+. **2/2** a fresh unique WireGuard account as a
Shadowrocket `wg://` link (raw keys, `reserved=a/b/c`, endpoint
`162.159.192.1:2408`, name in fragment); copy → Shadowrocket →
Add Server from clipboard. WireGuard may not connect where the
ISP filters WG UDP — MASQUE is the proven path. Each account is
recorded separately (unique name, expiry, delete); 📋 Re-copy
from either key re-sends both blocks.

Private chat only; configs contain private keys — never share them.
Per-user 60s cooldown plus, when Upstash env vars are set, a durable
counter (30/hour total, 10/day per user, MYWG counts 1), fail-closed
if Redis is unreachable. Admin generation is unlimited. Uses
Cloudflare's undocumented client API (same as Diniboy1123/usque);
may rate-limit datacenter IPs, in which case the bot replies with a
retry message.

## Mini App

Telegram Mini App (2027-01-01): Telegram's built-in **App**
menu button (only button, both roles) opens the full-screen app at
<https://mysub-bot.vercel.app/app.html> — Home (device probe +
generate, 1 SUB key, 2 ready links copy: Hiddify + Shadowrocket),
My Keys (re-copy + **Device probe / re-configure endpoints**: admin any key, non-admin own key — fresh device probe rewrites FPWG endpoints in the same subscription/link, no new key/monthly claim), and for admin an Admin tab (stats) plus
Admin/Non-admin key sections (re-copy/limit/unlimit/expire/
terminate/delete/ban/extend/endpoint), Settings
(service toggles, default expiry, reset limits, unban all,
cleanup, terminate all) and Server editor.
Every `/api/app` call requires signed Telegram `initData`;
non-admin = 1 key/month, own keys only, admin actions warn
"Only admin has access"; admin = unlimited. No chat fallback
menus. On `/start` the bot sets the persistent chat menu
button via `setChatMenuButton` to **App** → app.html.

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
   `sub`, `country`, `mywg`, `stats`, `help`; `/setdescription`.

The webhook fails closed (503) until both env vars are set, and rejects
requests without the matching `x-telegram-bot-api-secret-token` header.
Health check: `GET /api/webhook` → `{"ok":true,"service":"mysub-bot"}`.

## Develop / test

```sh
npm test          # node --test, no dependencies
npm run dev       # vercel dev (needs .env.local with the two vars)
```

## Admin panel (`/admin`)

Admin-only (Telegram user IDs in `ADMIN_IDS`, fail-closed when unset;
non-admins get the generic reply, no hint). Send `/myid` to the bot to
get your ID, set `ADMIN_IDS` in Vercel Production env, redeploy.

Every MYWG issuance gets a **unique name** — `MYWG01AA`
(`MYWG<seq ≥2 digits, grows past 99><2 random letters>`, Redis
counter; old CFWG names remain resolvable). The name is in the
generation caption, Hiddify profile-title/tag/filename
(`MYWG01AA.json`), `/keys`
list/detail, and commands accept name or ID: `/keys MYWG01AA`,
`/terminate MYWG01AA`, `/limit MYWG01AA 7`, `/unlimit MYWG01AA`.
Pre-naming issuances are backfilled on `/keys` list. Every issuance
is recorded in Upstash Redis **before the key is sent**: name, random ID,
type, timestamp, HMAC-hashed user ID, endpoint, status, expiry —
private keys **never plaintext** (re-copy blocks below are ciphertext
only). If recording fails, the key is withheld, its
Cloudflare device is deleted, and the admin is warned (no unrecorded
keys, no expiry claimed in the caption unless recorded). Panel: stats (today/total,
active/terminated/expired, expiring ≤7d, registrations this hour),
Keys list (`/keys`) is **separated by owner**: 🛠 Admin Keys and
👤 Non-admin Keys sections with active/total counts (also in Stats
and Admin home), each 5 per page with ‹ › pagination — ℹ️ detail
(shows Owner) + 🛑 terminate per row; 👤 ban / 🔓 unban in detail,
one by one. Non-admins only ever see their own keys.
**📋 Re-copy** (detail button or `/recopy <name|id>`): the exact
copyable block delivered at generation (MYWG/FPWG MASQUE paste)
is retained **only as AES-256-GCM ciphertext**
(`REGISTRY_ENCRYPTION_KEY`, never plaintext/logged) and re-sent as
copyable code blocks. Keys generated before this feature show
“📋 Re-copy (unavailable)” — generate a new key. Stored blocks are
removed on terminate, expire, delete, and ban.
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
confirm + count; active keys untouched. 🛑 Terminate all likewise
requires a confirm tap with the active-key count. `/admin` settings
view shows default expiry, service toggles and limits with inline
buttons: flip `global|mywg` on/off, set default expiry
never/7/30/90d. Also `/terminate <name|id>`, `/terminateall yes`, `/toggle
global|mywg on|off`, `/setexpiry <days>` (0 = never,
default 30, new issuances), rate-limit reset, unban-all. Admin is
never blocked by ban/cooldown/caps/toggles (generation unlimited);
toggles/limits apply to non-admins only.

**Real expiry / terminate-delete:** to delete a device after its
expiry (or on terminate), the Cloudflare account ID + access token
are retained **only as AES-256-GCM ciphertext** in Redis, encrypted
with `REGISTRY_ENCRYPTION_KEY` (32-byte base64, Vercel Production env
only — never in Redis/logs, decrypted only for the DELETE call,
ciphertext wiped after). Daily Vercel Cron (`/api/cron-expire`,
**`CRON_SECRET` required** — the endpoint fails closed with 503
without it; Vercel sends the Bearer header automatically when the
env var is set) plus a throttled opportunistic sweep delete expired
devices — so expiry is **enforced at the next daily sweep**, not at
the exact shown timestamp (UI says so). Sweep/cron failure
(unavailable registry, failed/skipped terminations, cron secret
mismatch/unset) sends a Telegram alert to `ADMIN_IDS` only,
deduped/throttled 24h per reason. Expiry does not ban reissue,
manual terminate does. The
sweep re-checks each record (active + `expires_at` passed) before
deleting, so extended keys are never killed by a stale queue entry.
If retained credentials cannot be decrypted (key unset/rotated),
terminate/delete/sweep abort and keep the record + ciphertext —
restore the correct `REGISTRY_ENCRYPTION_KEY` and retry; nothing is
wiped or orphaned. If `REGISTRY_ENCRYPTION_KEY` is unset, new keys
get no retained credentials, expiry is inactive and terminate is
soft-only (registry revoke + reissue ban) — the panel warns.
Issuances from before this feature have no retained credentials and
stay soft-only. Risk accepted by owner: Redis +
encryption-key leak together would expose retained account tokens.

**One-tab interactive UX + Server editor:** ONE tab message per chat
(id persisted in Redis) — home/keys/admin/settings/help/probe prompt
and text commands (`/start`, `/keys`, `/admin`…) all edit that same
message in place, never a new menu message. Generation loading/done
frames live in the tab; the copy block is the only separate message
(tap-copy), with ‹ Back to tab (homes the tab, removes the copy).
Callback
toasts confirm actions, keys pagination/toggles/confirms update in
place. **Animated buttons** (Telegram-native: inline buttons can't
run CSS, so motion is live state change) — semantic colored styles
(primary generate / success done / danger failed), generation
edits the tapped message through milestone progress frames
(spinner + ASCII bar `████░░░░░░ 40%` + `⏳ Generating MYWG… 40%`
button, throttled ≥700 ms, ≤6 edits) ending `✅ MYWG ready`
(success) or `⚠️ failed` + Retry; the FPWG probe Mini App button
pulses while probing, fills an animated progress track, and flips
▶ → ⏳ → ✅/🔄 with haptics (reduced-motion respected). Admin **Server editor**
(Settings → 🖥 Server editor, or `/server`): MASQUE endpoint mode
(fixed / custom host:port — custom IPv4/hostname/[IPv6]:port is
applied exactly as entered, entered port included, and invalid
values are rejected, never silently mangled), custom endpoint, port override,
Hiddify scanner on/off, vhttp auto/h3/h2 —
buttons + validated text-input flow (send value as next message,
`/cancel` aborts, invalid values retry), stored in Redis, applied to
**new** MYWG generation only, ♻️ reset-to-defaults included.
Per-key ✏️ Edit endpoint updates the registry endpoint only — a
delivered key cannot change; regenerate MYWG for a key using it.

## /fpwg — FPWG (1 subscription link: Freeport-edge Hiddify MASQUE + Shadowrocket)

🛰 Generate FPWG opens the **device edge probe** Mini App first
(`public/probe.html`): reachability + timing of MASQUE/WG edge
candidates from the device (~20s, animated progress) — answered
(TCP+TLS completed) ranks above refused, timeout = dead and excluded;
dead edges remembered per user 7 days and skipped, ISP port success
learned so allowed ports probe first, burst speed test (req/s) on
top-3 MASQUE breaks ties, and the subscription message carries a
📡 Re-probe button when FPWG fails. Signed `initData` POST to
`/api/probe` (HMAC-verified, WARP-range validated; monthly limit applies), then
FPWG generates with device-best edges. `/fpwg` offers probe +
⚡ Generate now. Probe never dead-ends: all-timeout/empty results, submit auto-retry ×4 with idempotent `probeId` (lost response ≠ double generation), in-Mini-App ⚡ Freeport fallback button, plan/submit timeouts on all WebViews, Freeport fetch retry + parallel MASQUE/WG, 60s function budget. Probe skipped/failed/stale (>10 min) → endpoint taken
**directly, unmodified** from Freeport's public edge-board API
(`freeport-edge-board.freeport-mhd.workers.dev/v1/edges?p=masque-h3`
+ `p=masque-h2`): best H3 edge seeds the MASQUE endpoint, best H2
edge the HTTP/2 fallback, verbatim addr:port. API down → default
MASQUE endpoints. Output: exactly **2 copyable blocks** (no
files) — **1/2** Hiddify MASQUE paste, auto-name `FPWGxx`, fresh
unique account; **2/2** Shadowrocket `wg://` link, fresh unique
WireGuard account, endpoint = device-probe WG edge, else Freeport
best `wireguard` edge verbatim (`p=wireguard`), else
`162.159.192.1:2408`. Same registry/admin; 📋 Re-copy from
either key re-sends both blocks. Note: probe is reachability/timing,
not a real UDP/QUIC handshake (browser limit); MASQUE is proven.

Credit: Freeport (AGPL-3.0). No Freeport code is embedded or copied
in this bot — only its public API is fetched, so AGPL copyleft does
not attach to this codebase. If Freeport code were ever embedded,
the combined work would need AGPL-3.0 licensing + source offer.


## Buy More

Non-admins: 1 free key/month. **Buy More** (app Home only) leads to https://t.me/user_8372602610. Users can **Request extra key** in the app; admin approves (+1 generation credit) or declines per request in Admin → Key requests, and the user is notified. Admin can also **Delete** a request or **Clear history** there (confirm first; pending requests are removed so users may re-request, granted credits stay).

## User management (admin)

Admin → **Users**: every known user (from keys, key requests, bans, and
profiles touched on app open) with key/request counts, credits, monthly
next-free date and last seen. Per user: **View keys/requests**, **Grant +1
credit**, **Reset limit** (clears monthly claim, credits stay),
**Ban/Unban**, **Delete keys** (all their keys, devices deleted, links
revoked). Hidden from non-admins; API denies them with
"Only admin has access". Raw Telegram IDs are never stored plain.
