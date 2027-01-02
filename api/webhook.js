import { handleUpdate, secretMatches, renderTab, mainMenu } from "../lib/bot.js";
import { isAdmin } from "../lib/admin.js";

// Vercel serverless: POST /api/webhook (Telegram), GET = health.
// Fails closed without both env vars. No Cloudflare.
export const config = { api: { bodyParser: false } };

async function readBody(req) {
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Forward EVERY env var lib/ reads — omitting ADMIN_IDS / Upstash here
// silently disables admin panel, registry and durable rate limit.
export function envFromProcess(p = process.env) {
  return {
    BOT_TOKEN: p.BOT_TOKEN,
    WEBHOOK_SECRET: p.WEBHOOK_SECRET,
    ADMIN_IDS: p.ADMIN_IDS,
    UPSTASH_REDIS_REST_URL: p.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: p.UPSTASH_REDIS_REST_TOKEN,
    KV_REST_API_URL: p.KV_REST_API_URL,
    KV_REST_API_TOKEN: p.KV_REST_API_TOKEN,
    REGISTRY_ENCRYPTION_KEY: p.REGISTRY_ENCRYPTION_KEY,
    CRON_SECRET: p.CRON_SECRET,
    USER_HASH_SECRET: p.USER_HASH_SECRET,
  };
}

export default async function handler(req, res) {
  if (req.method === "GET") return res.status(200).json({ ok: true, service: "mysub-bot" });
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const env = envFromProcess();
  if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) return res.status(503).send("not configured");
  if (!secretMatches(req.headers["x-telegram-bot-api-secret-token"], env.WEBHOOK_SECRET))
    return res.status(401).send("unauthorized");
  const body = await readBody(req);
  if (body === null) return res.status(413).send("too large");
  let update;
  try { update = JSON.parse(body); } catch { return res.status(400).send("bad json"); }
  try { await handleUpdate(update, env); } catch (e) {
    // Never silent: log for Vercel runtime logs + emergency reply to
    // the admin so a crash doesn't look like a dead bot. 200 below
    // still avoids Telegram retry duplicates.
    console.error("handleUpdate failed:", e?.stack || e);
    const chatId = update?.callback_query?.message?.chat?.id ?? update?.message?.chat?.id;
    const senderId = update?.message?.from?.id ?? update?.callback_query?.from?.id;
    if (chatId && isAdmin(senderId, env)) {
      await renderTab(env, chatId,
        "⚠️ Bot hit an error — send /start to retry.", mainMenu(true), fetch,
        update?.callback_query?.message?.message_id
          ? { messageId: update.callback_query.message.message_id }
          : { fresh: true }).catch(() => null);
    }
  }
  return res.status(200).json({ ok: true });
}
