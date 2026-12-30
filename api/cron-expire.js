import { createHash, timingSafeEqual } from "node:crypto";
import { envFromProcess } from "./webhook.js";
import { sweepExpired } from "../lib/admin.js";

/** Constant-time Bearer check. Both sides are hashed first so
 * timingSafeEqual always compares equal-length buffers and the
 * secret length is not leaked by an early length return. */
export function cronAuthorized(header, secret) {
  if (!secret || typeof header !== "string") return false;
  const given = createHash("sha256").update(header).digest();
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(given, expected);
}

// Vercel Cron (daily): delete Cloudflare devices past expiry.
// Fail CLOSED: without CRON_SECRET the endpoint is disabled (503),
// never open. Vercel sends Authorization: Bearer $CRON_SECRET
// automatically when the env var is set on the project.
export default async function handler(req, res) {
  const env = envFromProcess();
  if (!env.CRON_SECRET) {
    return res.status(503).json({ ok: false, error: "cron not configured" });
  }
  if (!cronAuthorized(req.headers.authorization, env.CRON_SECRET)) {
    return res.status(401).json({ ok: false });
  }
  const r = await sweepExpired(env);
  return res.status(200).json({ ok: true, ...r });
}
