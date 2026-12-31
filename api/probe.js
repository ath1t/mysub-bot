import { acceptProbe, probePlan } from "../lib/probe.js";
import { handleUsque } from "../lib/bot.js";
import { envFromProcess } from "./webhook.js";

// POST /api/probe — Mini App phone edge probe results (signed
// initData, admin-only), then FPWG generation with phone-best edges
// sent to the admin's private chat. No secrets in probe payload.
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
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const env = envFromProcess();
  if (!env.BOT_TOKEN) return res.status(503).json({ ok: false });
  const body = await readBody(req);
  if (!body) return res.status(400).json({ ok: false });
  if (body.action === "plan") { // dead-edge skip + ISP port order
    const plan = await probePlan(env, body);
    return res.status(plan.ok ? 200 : plan.status).json(plan);
  }
  const accepted = await acceptProbe(env, body);
  if (!accepted.ok) return res.status(accepted.status).json({ ok: false });
  const state = {};
  const generated = await handleUsque(
    { chatId: accepted.userId, chatType: "private",
      userId: accepted.userId, isBot: false },
    env, fetch, "fpwg", { phoneEdges: accepted.edges, state, ui: { fresh: true } })
    .catch((e) => { state.reason = String(e?.message || e).slice(0, 200);
      return false; });
  if (!generated) console.error("probe generation failed:", state.reason || "unknown");
  return res.status(generated ? 200 : 502)
    .json({ ok: generated, error: generated ? undefined : (state.reason || "generation failed") });
}
