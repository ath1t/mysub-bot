// Thio's OWN WARP edge scanner — no freeport API dependency.
// Probes Cloudflare WARP endpoint candidates from the Vercel function
// with TCP connects (443, +8443 for MASQUE candidates) and ranks by
// latency. HONEST LIMIT: WireGuard is UDP and a real WG handshake
// can't be probed from serverless (no device keys, UDP egress not
// guaranteed) — TCP reachability/latency from Vercel's region is a
// proxy signal only. It does NOT measure Thio's ISP path in Myanmar;
// an edge fast from Vercel may still be blocked/slow for him, which
// is why mode "mybest" is opt-in and default stays fixed engage:2408.
import net from "node:net";
import { redis, registryConfigured } from "./admin.js";
import { FALLBACK_ENDPOINT, isWarpEndpoint } from "./freeport.js";

export const EDGE_SCAN_KEY = "mysub:edgescan";
export const EDGE_SCAN_STALE_MS = 36 * 3_600_000; // daily cron + slack
const PROBE_TIMEOUT_MS = 2500;
const CONCURRENCY = 16;

// Sampled candidates: WARP WG ranges + engage hostname + MASQUE H2/H3.
export function edgeCandidates() {
  const out = [{ host: "engage.cloudflareclient.com", kind: "wg", ports: [443] }];
  for (const p of ["162.159.192", "162.159.193", "162.159.194", "162.159.195",
                   "188.114.96", "188.114.97", "188.114.98", "188.114.99"])
    for (const last of [1, 2, 10, 100])
      out.push({ host: `${p}.${last}`, kind: "wg", ports: [443] });
  for (const host of ["162.159.198.1", "162.159.198.2"])
    out.push({ host, kind: "masque", ports: [443, 8443] });
  return out;
}

/** One TCP connect; resolves latency ms or null. Injectable for tests. */
export function tcpProbe(host, port, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const sock = net.connect({ host, port });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(Date.now() - t0));
    sock.once("timeout", () => done(null));
    sock.once("error", () => done(null));
  });
}

/** Rank probe results: reachable first, lowest latency (score) first. */
export function rankEdges(results) {
  return [...results]
    .filter((r) => r && typeof r.host === "string")
    .map((r) => ({ ...r, score: Number.isFinite(r.latencyMs) ? r.latencyMs : Infinity }))
    .sort((a, b) => a.score - b.score);
}

/** Probe all candidates (bounded concurrency). Returns ranked results. */
export async function scanEdges({ probe = tcpProbe, candidates = edgeCandidates() } = {}) {
  const jobs = candidates.flatMap((c) => c.ports.map((port) => ({ ...c, port })));
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      const { host, kind, port } = jobs[i];
      let latencyMs = null;
      try { latencyMs = await probe(host, port); } catch { latencyMs = null; }
      results[i] = { host, kind, port,
        latencyMs: Number.isFinite(latencyMs) ? Math.round(latencyMs) : null };
    }
  }));
  return rankEdges(results);
}

/** Best WG endpoint "ip:2408" from ranked results, or null.
 *  MASQUE candidates excluded; IPs re-validated against WARP ranges. */
export function bestEdgeEndpoint(ranked) {
  for (const r of ranked || []) {
    if (r.kind !== "wg" || !Number.isFinite(r.latencyMs)) continue;
    if (r.host === "engage.cloudflareclient.com") return FALLBACK_ENDPOINT;
    if (isWarpEndpoint(r.host, 2408)) return `${r.host}:2408`;
  }
  return null;
}

/** Scan + store ranked top-20 in Redis with timestamp. */
export async function scanAndStore(env, { probe, fetchImpl = fetch, now = Date.now() } = {}) {
  const ranked = await scanEdges(probe ? { probe } : {});
  const record = { at: now, results: ranked.slice(0, 20),
    best: bestEdgeEndpoint(ranked) };
  if (registryConfigured(env))
    await redis(env, [["SET", EDGE_SCAN_KEY, JSON.stringify(record)]], fetchImpl);
  return record;
}

export async function getEdgeScan(env, fetchImpl = fetch) {
  if (!registryConfigured(env)) return null;
  const out = await redis(env, [["GET", EDGE_SCAN_KEY]], fetchImpl);
  try { return out?.[0] ? JSON.parse(out[0]) : null; } catch { return null; }
}

/** Endpoint for mode "mybest": fresh scan best, else engage fallback. */
export async function myBestEndpoint(env, fetchImpl = fetch, now = Date.now()) {
  const scan = await getEdgeScan(env, fetchImpl);
  if (!scan || now - scan.at > EDGE_SCAN_STALE_MS || !scan.best)
    return FALLBACK_ENDPOINT;
  return scan.best;
}
