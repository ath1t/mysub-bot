import { envFromProcess } from "./webhook.js";
import { sweepExpired } from "../lib/admin.js";

// Vercel Cron (daily): delete Cloudflare devices past expiry.
// If CRON_SECRET is set, require Vercel's Authorization: Bearer header.
export default async function handler(req, res) {
  const env = envFromProcess();
  if (env.CRON_SECRET &&
      req.headers.authorization !== `Bearer ${env.CRON_SECRET}`) {
    return res.status(401).json({ ok: false });
  }
  const r = await sweepExpired(env);
  return res.status(200).json({ ok: true, ...r });
}
