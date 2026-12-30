import { createHash, timingSafeEqual } from "node:crypto";
import { envFromProcess } from "./webhook.js";
import { sweepExpired, alertAdmins, alertSweepFailure } from "../lib/admin.js";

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
    await alertAdmins(env, "cron not configured (CRON_SECRET unset)", "daily cron");
    return res.status(503).json({ ok: false, error: "cron not configured" });
  }
  if (!cronAuthorized(req.headers.authorization, env.CRON_SECRET)) {
    // Throttled 24h, so probing this endpoint cannot spam the admin.
    await alertAdmins(env, "cron authorization failed (secret mismatch)", "daily cron");
    return res.status(401).json({ ok: false });
  }
  try {
    const r = await sweepExpired(env);
    const alert = await alertSweepFailure(env, r, "daily cron");
    const failed = Boolean(r.unavailable || r.failed > 0 || r.skipped > 0);
    return res.status(failed ? 500 : 200).json({ ok: !failed, ...r, alerted: alert.sent > 0 });
  } catch {
    await alertAdmins(env, "cron sweep threw an error", "daily cron");
    return res.status(500).json({ ok: false, error: "sweep failed" });
  }
}
