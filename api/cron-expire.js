import { envFromProcess } from "./webhook.js";
import { sweepExpired } from "../lib/admin.js";
import { scanAndStore } from "../lib/edgescan.js";

// Vercel Cron (daily): delete Cloudflare devices past expiry, then
// rescan WARP edges (own scanner) so "My best edge" stays fresh.
// If CRON_SECRET is set, require Vercel's Authorization: Bearer header.
export default async function handler(req, res) {
  const env = envFromProcess();
  if (env.CRON_SECRET &&
      req.headers.authorization !== `Bearer ${env.CRON_SECRET}`) {
    return res.status(401).json({ ok: false });
  }
  const r = await sweepExpired(env);
  let edgeBest = null;
  try { edgeBest = (await scanAndStore(env)).best; } catch { /* scan optional */ }
  return res.status(200).json({ ok: true, ...r, edgeBest });
}
