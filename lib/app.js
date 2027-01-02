// Telegram Mini App API (Thio 2027-01-01): full-screen app style.
// Every action requires signed initData. Role-separated: non-admin
// Generate (1/month, enforced in handleUsque) + own My Keys only;
// admin unlimited + admin panel (stats, admin/non-admin key
// sections, terminate/delete/ban/extend). Chat remains fallback.
import { verifyInitData, acceptProbe, claimProbe, settleProbe, probePlan } from "./probe.js";
import { isAdmin, parseAdminIds, adminStats, listUserIssuances,
  listIssuancesByOwner, issuanceOwnerKind, issuanceLabel, getIssuance,
  getSubscriptionLink, getCopyBlocks, updateSubscriptionBlocks, terminateIssuance, deleteIssuance, setUserBan,
  extendIssuance, userHash, setIssuanceLimit, setIssuanceEndpoint,
  setService, setExpiryDays, resetLimits, unbanAll, terminateAll,
  countDeadIssuances, deleteDeadIssuances, getServerSettings,
  setServerSetting, resetServerSettings, generationGate, redis,
  registryConfigured, SERVICES } from "./admin.js";
import { handleUsque } from "./bot.js";
import { reconfigureBlocks, endpointLabel } from "./reconfigure.js";
import { fetchFreeportMasqueEdges, fetchFreeportWgEdge } from "./freeport.js";
import { BUY_MORE_URL, createKeyRequest, myKeyRequest, listKeyRequests, decideKeyRequest,
  deleteKeyRequest, clearKeyRequests } from "./buy.js";
import { extraCredits } from "./ratelimit.js";
import { touchUser, listUsers, userDetail, userAction } from "./users.js";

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

  if (action === "me") {
    await touchUser(env, user, fetchImpl, now).catch(() => null);
    const [credits, req] = admin ? [0, null] : await Promise.all([
      extraCredits(user.id, env, fetchImpl).catch(() => 0),
      myKeyRequest(env, user.id, fetchImpl).catch(() => null)]);
    return { status: 200, json: { ok: true, admin, buyMore: BUY_MORE_URL,
      credits, requestPending: !!req?.pending,
      name: user.first_name || "there", limit: admin ? "unlimited" : "1 key / month" } };
  }

  if (action === "request-extra") {
    if (admin) return { status: 200, json: { ok: true, admin: true } };
    const gate = await generationGate(env, "mywg", user.id, fetchImpl);
    if (!gate.ok && gate.reason === "banned")
      return { status: 403, json: { ok: false, error: "Generation is disabled for your account." } };
    if (!gate.ok && gate.reason === "unavailable")
      return { status: 503, json: { ok: false, error: "request unavailable, try again" } };
    const r = await createKeyRequest(env, user, fetchImpl, now);
    if (!r.ok) return { status: 503, json: { ok: false, error: "request unavailable, try again" } };
    return { status: 200, json: { ok: true, duplicate: !!r.duplicate,
      request: r.request, buyMore: BUY_MORE_URL } };
  }
  if (action === "admin-requests") {
    if (!admin) return deny;
    const requests = await listKeyRequests(env, fetchImpl);
    if (!requests) return { status: 503, json: { ok: false, error: "registry unavailable" } };
    return { status: 200, json: { ok: true, requests } };
  }
  if (action === "admin-request-decide") {
    if (!admin) return deny;
    const r = await decideKeyRequest(env, String(body.id || ""),
      body.decision === "approve", fetchImpl, now);
    return { status: r.ok ? 200 : 409, json: { ok: r.ok, ...r,
      error: r.ok ? undefined : r.reason } };
  }

  if (action === "admin-request-delete") {
    if (!admin) return deny;
    const r = await deleteKeyRequest(env, String(body.id || ""), fetchImpl);
    return { status: r.ok ? 200 : r.reason === "unavailable" ? 503 : 404,
      json: { ok: r.ok, ...r, error: r.ok ? undefined : r.reason } };
  }
  if (action === "admin-requests-clear") {
    if (!admin) return deny;
    const r = await clearKeyRequests(env, fetchImpl);
    return { status: r.ok ? 200 : 503,
      json: { ok: r.ok, ...r, error: r.ok ? undefined : r.reason } };
  }

  // User management (admin only; hidden + denied for non-admins).
  if (action === "admin-users") {
    if (!admin) return deny;
    const users = await listUsers(env, fetchImpl, now);
    if (!users) return { status: 503, json: { ok: false, error: "registry unavailable" } };
    return { status: 200, json: { ok: true, users } };
  }
  if (action === "admin-user") {
    if (!admin) return deny;
    const r = await userDetail(env, String(body.hash || ""), fetchImpl, now);
    if (!r) return { status: 503, json: { ok: false, error: "registry unavailable" } };
    if (!r.user) return { status: 404, json: { ok: false, error: "user not found" } };
    return { status: 200, json: { ok: true, ...r } };
  }
  if (action === "admin-user-action") {
    if (!admin) return deny;
    const r = await userAction(env, String(body.hash || ""),
      String(body.op || ""), fetchImpl);
    return { status: r.ok ? 200 : r.reason === "unknown op" ? 400 : 409,
      json: { ok: r.ok, ...r, error: r.ok ? undefined : r.reason } };
  }

  if (action === "plan") {
    const plan = await probePlan(env, body, fetchImpl, now)
      .catch(() => ({ ok: true, skip: [], portOrder: [] }));
    return { status: plan.ok ? 200 : plan.status || 401, json: plan };
  }

  if (action === "generate") {
    if (!admin) {
      const gate = await generationGate(env, "mywg", user.id, fetchImpl);
      if (!gate.ok) return { status: gate.reason === "unavailable" ? 503 : 403,
        json: { ok: false, error: gate.reason === "banned"
          ? "Generation is disabled for your account."
          : gate.reason === "off"
          ? "Generation is temporarily off. Try again later."
          : "Generation is unavailable right now. Please try again later." } };
    }
    const claim = await claimProbe(env, user.id, body.probeId, fetchImpl).catch(() => "unavailable");
    if (claim === "duplicate") return { status: 200, json: { ok: true, duplicate: true } };
    if (claim === "pending") return { status: 202, json: { ok: false, pending: true } };
    const accepted = await acceptProbe(env, body, fetchImpl, now)
      .catch(() => ({ ok: false, status: 502, reason: "probe intake failed" }));
    if (!accepted.ok) {
      await settleProbe(env, user.id, body.probeId, false, fetchImpl).catch(() => null);
      return { status: accepted.status || 502,
        json: { ok: false, error: accepted.reason || "probe rejected" } };
    }
    const state = {};
    const generated = await handleUsque(
      { chatId: user.id, chatType: "private", userId: user.id, isBot: false },
      env, fetchImpl, "combined",
      { deviceEdges: accepted.edges, state, silentChat: true })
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
    if (!admin && item.banned)
      return { status: 403, json: { ok: false, error: "account banned" } };
    const r = await getSubscriptionLink(env, item.id, fetchImpl);
    if (!r.ok) return { status: 409, json: { ok: false,
      error: r.reason === "not-active" ? `key is ${item.status}` : "re-copy unavailable" } };
    return { status: 200, json: { ok: true, ...links(r.url, issuanceLabel(r.item)) } };
  }


  // Device probe again in key settings (Thio 2027-01-02): admin
  // any key, non-admin own key only. Re-configures FPWG endpoints
  // in the SAME subscription/link; no monthly claim, no new key.
  if (action === "reconfigure") {
    const item = await getIssuance(env, String(body.id || ""), fetchImpl);
    if (!item || (!admin && item.user !== userHash(user.id, env)))
      return { status: 404, json: { ok: false, error: "key not found" } };
    if (!admin && item.banned)
      return { status: 403, json: { ok: false, error: "account banned" } };
    if (item.status !== "active")
      return { status: 409, json: { ok: false, error: `key is ${item.status}` } };
    if (!admin && registryConfigured(env)) {
      const cd = await redis(env,
        [["SET", `mysub:reconf:cd:${userHash(user.id, env)}`, "1", "NX", "EX", 30]],
        fetchImpl);
      if (cd && cd[0] !== "OK")
        return { status: 429, json: { ok: false, error: "wait 30s before re-configuring again" } };
    }
    const accepted = await acceptProbe(env, body, fetchImpl, now)
      .catch(() => ({ ok: false, status: 502, reason: "probe intake failed" }));
    if (!accepted.ok) return { status: accepted.status || 502,
      json: { ok: false, error: accepted.reason || "probe rejected" } };
    let edges = accepted.edges, source = "your device probe";
    if (!edges?.masque || !edges?.wg) {
      const [fpM, fpW] = await Promise.all([
        edges?.masque ? null : fetchFreeportMasqueEdges(fetchImpl).catch(() => null),
        edges?.wg ? null : fetchFreeportWgEdge(fetchImpl).catch(() => null)]);
      edges = { masque: edges?.masque || (fpM?.h3 ? fpM : null),
        wg: edges?.wg || fpW || null };
      if (!accepted.edges) source = "Freeport (device probe found nothing)";
    }
    const cur = await getCopyBlocks(env, item.id, fetchImpl);
    if (!cur.ok) return { status: 409, json: { ok: false,
      error: "re-configure unavailable for this key" } };
    const next = reconfigureBlocks(cur.blocks, edges);
    if (!next) return { status: 502, json: { ok: false,
      error: "no reachable edges found — try device probe again" } };
    // Ensure a live link exists first (old keys), then update it in
    // place so the same link serves the perfect endpoints.
    const link = await getSubscriptionLink(env, item.id, fetchImpl);
    if (!link.ok) return { status: 409, json: { ok: false,
      error: "re-configure unavailable for this key" } };
    const label = endpointLabel(edges, source);
    const upd = await updateSubscriptionBlocks(env, item.id, next, label, fetchImpl);
    if (!upd.ok) return { status: 502, json: { ok: false,
      error: "re-configure failed — link unchanged, retry" } };
    return { status: 200, json: { ok: true, endpoint: label,
      fallback: source.startsWith("Freeport") || undefined,
      ...links(link.url, issuanceLabel(item)) } };
  }

  if (action === "admin-settings") {
    if (!admin) return deny;
    const [stats, server, dead] = await Promise.all([
      adminStats(env, fetchImpl, now), getServerSettings(env, fetchImpl),
      countDeadIssuances(env, fetchImpl).catch(() => null)]);
    if (!stats) return { status: 503, json: { ok: false, error: "registry unavailable" } };
    return { status: 200, json: { ok: true, stats, server, dead } };
  }

  if (action === "admin-global") {
    if (!admin) return deny;
    const op = String(body.op || "");
    let r;
    if (op === "toggle" && SERVICES.includes(body.service)) {
      const st = await adminStats(env, fetchImpl, now);
      if (!st) return { status: 503, json: { ok: false, error: "registry unavailable" } };
      r = await setService(env, body.service, st.services[body.service] !== "on", fetchImpl);
    } else if (op === "setexp" && [0,7,30,90].includes(Number(body.days)))
      r = await setExpiryDays(env, Number(body.days), fetchImpl);
    else if (op === "reset") r = await resetLimits(env, fetchImpl);
    else if (op === "unbanall") r = await unbanAll(env, fetchImpl);
    else if (op === "termall") r = await terminateAll(env, fetchImpl);
    else if (op === "cleanup") r = await deleteDeadIssuances(env, fetchImpl);
    else if (op === "server-mode") r = await setServerSetting(env, "endpointMode", body.value, fetchImpl);
    else if (op === "server-scanner") {
      const sv = await getServerSettings(env, fetchImpl);
      r = await setServerSetting(env, "scanner", sv.scanner ? "off" : "on", fetchImpl);
    } else if (op === "server-vhttp") {
      const sv = await getServerSettings(env, fetchImpl);
      r = await setServerSetting(env, "vhttp",
        { auto: "h3", h3: "h2", h2: "auto" }[sv.vhttp] || "auto", fetchImpl);
    } else if (op === "server-field" &&
        ["customEndpoint","portOverride"].includes(body.field))
      r = await setServerSetting(env, body.field, String(body.value ?? ""), fetchImpl);
    else if (op === "server-reset") r = await resetServerSettings(env, fetchImpl);
    else return { status: 400, json: { ok: false, error: "unknown op" } };
    const ok = r === true || r?.ok === true;
    return { status: ok ? 200 : 409, json: { ok, op, result: ok ? r : undefined,
      error: ok ? undefined : (r?.error || "action failed") } };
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
    else if (op === "limit" && [1,7,30,90].includes(Number(body.days)))
      r = await setIssuanceLimit(env, id, Number(body.days), fetchImpl, now);
    else if (op === "unlimit") r = await setIssuanceLimit(env, id, null, fetchImpl, now);
    else if (op === "expire") r = await terminateIssuance(env, id, fetchImpl, { reason: "expired" });
    else if (op === "endpoint") r = await setIssuanceEndpoint(env, id, String(body.value || ""), fetchImpl);
    else return { status: 400, json: { ok: false, error: "unknown op" } };
    const ok = r === true || r?.ok === true;
    return { status: ok ? 200 : 409, json: { ok, op,
      error: ok ? undefined : "action failed" } };
  }

  return { status: 400, json: { ok: false, error: "unknown action" } };
}
