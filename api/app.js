import { handleApp } from "../lib/app.js";
import { envFromProcess } from "./webhook.js";

// POST /api/app — Telegram Mini App (signed initData on every call).
export const config = { api: { bodyParser: false } };

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 50_000) return { __tooLarge: true };
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return null; }
}

export default async function handler(req, res) {
  try {
    if (req.method !== "POST")
      return res.status(405).json({ ok: false, error: "method" });
    const env = envFromProcess();
    if (!env.BOT_TOKEN)
      return res.status(503).json({ ok: false, error: "bot not configured" });
    const body = await readBody(req).catch(() => null);
    if (body?.__tooLarge)
      return res.status(413).json({ ok: false, error: "request too large" });
    if (!body || typeof body !== "object")
      return res.status(400).json({ ok: false, error: "bad request body" });
    const r = await handleApp(env, body);
    return res.status(r.status).json(r.json);
  } catch (e) {
    console.error("app handler error:", String(e?.message || e).slice(0, 200));
    return res.status(502).json({ ok: false, error: "app failed — retry" });
  }
}
