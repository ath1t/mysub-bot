// Personal subscription link: GET /s/<token> (rewrite -> /api/s?t=)
// Default/Hiddify UA: MASQUE paste (profile-title auto-name).
// ?format=sr|shadowrocket or Shadowrocket UA: base64(CRLF wg:// lines)
// — Shadowrocket Subscribe expects a base64 node list, plain lines fail.
// Revoked/expired/banned: 410. Unknown token: 404. No-store always.
import { getSubscription } from "../lib/admin.js";
import { envFromProcess } from "./webhook.js";

export function pickFormat(url, ua = "") {
  const f = String(url.searchParams.get("format") || "").toLowerCase();
  if (["sr", "shadowrocket", "wg"].includes(f)) return "wg";
  if (["hiddify", "masque"].includes(f)) return "masque";
  return /shadowrocket/i.test(ua) ? "wg" : "masque";
}

export async function handleSubscription(req, env, fetchImpl = fetch) {
  const url = new URL(req.url, "https://mysub-bot.vercel.app");
  const token = url.searchParams.get("t") ||
    url.pathname.split("/").filter(Boolean).pop() || "";
  const r = await getSubscription(env, token, fetchImpl);
  const headers = { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" };
  if (!r.ok)
    return { status: r.status, headers,
      body: r.status === 410 ? "subscription revoked or expired\n"
        : r.status === 503 ? "temporarily unavailable\n" : "not found\n" };
  const kind = pickFormat(url, req.headers?.["user-agent"] || req.headers?.get?.("user-agent") || "");
  const block = r.blocks.find((b) => b.kind === kind);
  if (!block)
    return { status: 404, headers, body: `format ${kind} unavailable\n` };
  if (kind === "wg") {
    // Shadowrocket subscription body = base64 of CRLF-joined node URIs.
    const lines = block.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (r.expires_at)
      headers["subscription-userinfo"] =
        `upload=0; download=0; total=0; expire=${Math.floor(r.expires_at / 1000)}`;
    return { status: 200, headers,
      body: Buffer.from(lines.join("\r\n") + "\r\n").toString("base64") + "\n" };
  }
  if (r.name) {
    headers["profile-title"] = `base64:${Buffer.from(r.name).toString("base64")}`;
    headers["content-disposition"] = `attachment; filename="${r.name}.txt"`;
  }
  headers["profile-update-interval"] = "24";
  if (r.expires_at)
    headers["subscription-userinfo"] =
      `upload=0; download=0; total=0; expire=${Math.floor(r.expires_at / 1000)}`;
  return { status: 200, headers,
    body: block.content.endsWith("\n") ? block.content : block.content + "\n" };
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("cache-control", "no-store");
    return res.end("method not allowed\n");
  }
  try {
    const env = envFromProcess();
    const out = await handleSubscription(req, env);
    res.statusCode = out.status;
    for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
    return res.end(req.method === "HEAD" ? undefined : out.body);
  } catch (e) {
    console.error("subscription handler error:", String(e?.message || e).slice(0, 200));
    res.statusCode = 502;
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-type", "text/plain; charset=utf-8");
    return res.end(req.method === "HEAD" ? undefined : "temporarily unavailable\n");
  }
}
