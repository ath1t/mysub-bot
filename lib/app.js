// Telegram Mini App API (Thio 2027-01-01): full-screen app style.
// Every action requires signed initData. Role-separated: non-admin
// Generate (1/month, enforced in handleUsque) + own My Keys only;
// admin unlimited + admin panel (stats, admin/non-admin key
// sections, terminate/delete/ban/extend). Chat remains fallback.
import { verifyInitData, acceptProbe, claimProbe, settleProbe, probePlan } from "./probe.js";
import { isAdmin, parseAdminIds, adminStats, listUserIssuances,
  listIssuancesByOwner, issuanceOwnerKind, issuanceLabel, getIssuance,
  getSubscriptionLink, terminateIssuance, deleteIssuance, setUserBan,
  extendIssuance, userHash } from "./admin.js";
import { handleUsque } from "./bot.js";

const clean = (env) => (r) => r && ({
  id: r.id, name: issuanceLabel(r), type: r.type, status: r.status,
  ts: r.ts || null, expires_at: r.expires_at || null,
  endpoint: r.endpoint || null, banned: !!r.banned,
  owner: issuanceOwnerKind(r, env),
});
const links = (url, name) => ({ name, hiddify: url, shadowrocket: url + "?format=sr" });

export async function handleApp(env, body, fetchImpl = fetch, now = Date.now()) {
  const user = verifyInitData(body?.initData, env?.BOT_TOKEN, now);
  if (!user) return { status: 401, json: { ok: false, error: "Only admin has access" } };
  if (parseAdminIds(env).size === 0)
    return { status: 403, json: { ok: false, error: "Only admin has access" } };
  const admin = isAdmin(user.id, env);
  const action = String(body?.action || "me");
  const deny = { status: 403, json: { ok: false, error: "Only admin has access" } };

  if (action === "me")
    return { status: 200, json: { ok: true, admin,
      name: user.first_name || "there", limit: admin ? "unlimited" : "1 key / month" } };

  if (action === "plan") {
    const plan = await probePlan(env, body, fetchImpl, now)
      .catch(() => ({ ok: true, skip: [], portOrder: [] }));
    return { status: plan.ok ? 200 : plan.status || 401, json: plan };
  }

  if (action === "generate") {
    const accepted = await acceptProbe(env, body, fetchImpl, now)
      .catch(() => ({ ok: false, status: 502, reason: "probe intake failed" }));
    if (!accepted.ok) return { status: accepted.status || 502,
      json: { ok: false, error: accepted.reason || "probe rejected" } };
    const claim = await claimProbe(env, user.id, body.probeId, fetchImpl).catch(() => "unavailable");
    if (claim === "duplicate") return { status: 200, json: { ok: true, duplicate: true } };
    if (claim === "pending") return { status: 202, json: { ok: false, pending: true } };
    const state = {};
    const generated = await handleUsque(
      { chatId: user.id, chatType: "private", userId: user.id, isBot: false },
      env, fetchImpl, "combined",
      { phoneEdges: accepted.edges, state, ui: { fresh: true } })
      .catch((e) => { state.reason = String(e?.message || e).slice(0, 200); return false; });
    await settleProbe(env, user.id, body.probeId, generated, fetchImpl).catch(() => null);
    if (!generated) return { status: 502,
      json: { ok: false, error: state.reason || "generation failed" } };
    return { status: 200, json: { ok: true, fallback: accepted.fallback || undefined,
      ...(state.subUrl ? links(state.subUrl, state.subName || "SUB") : {}) } };
  }

  if (action === "keys") {
    const page = Math.max(0, Math.min(50, Number(body.page) || 0));
    if (admin && (body.owner === "admin" || body.owner === "user")) {
      const r = await listIssuancesByOwner(env, body.owner, fetchImpl, 10, page * 10);
      if (!r) return { status: 503, json: { ok: false, error: "registry unavailable" } };
      return { status: 200, json: { ok: true, admin, counts: r.counts,
        keys: r.rows.map(clean(env)) } };
    }
    const rows = await listUserIssuances(env, user.id, fetchImpl, 10, page * 10);
    if (!rows) return { status: 503, json: { ok: false, error: "registry unavailable" } };
    let counts;
    if (admin) {
      const r = await listIssuancesByOwner(env, "admin", fetchImpl, 1, 0).catch(() => null);
      counts = r?.counts;
    }
    return { status: 200, json: { ok: true, admin, counts, keys: rows.map(clean(env)) } };
  }

  if (action === "recopy") {
    const item = await getIssuance(env, String(body.id || ""), fetchImpl);
    if (!item || (!admin && item.user !== userHash(user.id, env)))
      return { status: 404, json: { ok: false, error: "key not found" } };
    const r = await getSubscriptionLink(env, item.id, fetchImpl);
    if (!r.ok) return { status: 409, json: { ok: false,
      error: r.reason === "not-active" ? `key is ${item.status}` : "re-copy unavailable" } };
    return { status: 200, json: { ok: true, ...links(r.url, issuanceLabel(r.item)) } };
  }

  if (action === "admin-stats") {
    if (!admin) return deny;
    const stats = await adminStats(env, fetchImpl, now);
    if (!stats) return { status: 503, json: { ok: false, error: "registry unavailable" } };
    return { status: 200, json: { ok: true, stats } };
  }

  if (action === "admin-action") {
    if (!admin) return deny;
    const id = String(body.id || ""), op = String(body.op || "");
    const item = await getIssuance(env, id, fetchImpl);
    if (!item) return { status: 404, json: { ok: false, error: "key not found" } };
    let r;
    if (op === "terminate") r = await terminateIssuance(env, id, fetchImpl);
    else if (op === "delete") r = await deleteIssuance(env, id, fetchImpl);
    else if (op === "ban") r = await setUserBan(env, item.user, true, fetchImpl);
    else if (op === "unban") r = await setUserBan(env, item.user, false, fetchImpl);
    else if (op === "extend") r = await extendIssuance(env, id, 30, fetchImpl, now);
    else return { status: 400, json: { ok: false, error: "unknown op" } };
    const ok = r === true || r?.ok === true;
    return { status: ok ? 200 : 409, json: { ok, op,
      error: ok ? undefined : "action failed" } };
  }

  return { status: 400, json: { ok: false, error: "unknown action" } };
}
