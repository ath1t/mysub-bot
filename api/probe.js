import { handleProbePost } from "../lib/phoneprobe.js";
import { envFromProcess } from "./webhook.js";

// POST /api/probe — phone-probe results from the Mini App.
// Auth: Telegram initData HMAC + ADMIN_IDS gate (in handleProbePost).
export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const env = envFromProcess();
  if (!env.BOT_TOKEN) return res.status(503).json({ ok: false });
  let raw = "";
  if (typeof req.body === "string") raw = req.body;
  else if (req.body && typeof req.body === "object") raw = JSON.stringify(req.body);
  else {
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 50_000) return res.status(413).json({ ok: false });
    }
  }
  let body;
  try { body = JSON.parse(raw); } catch { return res.status(400).json({ ok: false }); }
  const { status, body: out } = await handleProbePost(env, body);
  return res.status(status).json(out);
}
