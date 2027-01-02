import { acceptProbe, probePlan, claimProbe, settleProbe } from "../lib/probe.js";
import { handleUsque } from "../lib/bot.js";
import { envFromProcess } from "./webhook.js";

// POST /api/probe — Mini App device edge probe. Plan action returns
// dead-edge skip + ISP port order. Result action generates MYWG+FPWG
// with device-best edges, or Freeport edges when the probe found
// nothing (never a dead-end). probeId makes client retries
// idempotent. Every path returns JSON — no uncaught 502 HTML.
export const config = { api: { bodyParser: false } };

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 50_000) return null;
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
    if (!body || typeof body !== "object")
      return res.status(400).json({ ok: false, error: "bad request body" });
    if (body.action === "plan") { // dead-edge skip + ISP port order
      const plan = await probePlan(env, body).catch(() => ({ ok: true, skip: [], portOrder: [] }));
      return res.status(plan.ok ? 200 : plan.status).json(plan);
    }
    const accepted = await acceptProbe(env, body)
      .catch(() => ({ ok: false, status: 502, reason: "probe intake failed" }));
    if (!accepted.ok)
      return res.status(accepted.status || 502)
        .json({ ok: false, error: accepted.reason || "probe rejected" });
    const claim = await claimProbe(env, accepted.userId, body.probeId)
      .catch(() => "unavailable");
    if (claim === "duplicate") // retry of a completed submission
      return res.status(200).json({ ok: true, duplicate: true });
    if (claim === "pending") // first attempt still generating; client polls
      return res.status(202).json({ ok: false, pending: true });
    const state = {};
    const generated = await handleUsque(
      { chatId: accepted.userId, chatType: "private",
        userId: accepted.userId, isBot: false },
      env, fetch, "fpwg",
      { deviceEdges: accepted.edges, state, silentChat: true })
      .catch((e) => { state.reason = String(e?.message || e).slice(0, 200);
        return false; });
    await settleProbe(env, accepted.userId, body.probeId, generated)
      .catch(() => null);
    if (!generated) console.error("probe generation failed:", state.reason || "unknown");
    return res.status(generated ? 200 : 502).json({
      ok: generated, fallback: accepted.fallback || undefined,
      name: state.subName, hiddify: state.subUrl,
      shadowrocket: state.subUrl ? state.subUrl + "?format=sr" : undefined,
      error: generated ? undefined : (state.reason || "generation failed"),
    });
  } catch (e) {
    console.error("probe handler error:", String(e?.message || e).slice(0, 200));
    return res.status(502).json({ ok: false, error: "probe failed — retry" });
  }
}
