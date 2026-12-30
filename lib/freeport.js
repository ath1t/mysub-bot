// Best-edge endpoint selection via freeport edge board
// (https://freeport-edge-board.freeport-mhd.workers.dev, credit in
// README). Third-party data: every returned endpoint is validated
// against known Cloudflare WARP IPv4 ranges; anything outside is
// rejected (poisoned-response guard). Any failure -> null, caller
// falls back to engage.cloudflareclient.com:2408. Cached 15 min.
export const FREEPORT_URL =
  "https://freeport-edge-board.freeport-mhd.workers.dev/v1/edges?p=wireguard&ip=4";
export const FALLBACK_ENDPOINT = "engage.cloudflareclient.com:2408";
const CACHE_MS = 15 * 60_000;

// Cloudflare WARP WireGuard endpoint ranges.
const WARP_V4 = [
  ["162.159.192.", "162.159.193.", "162.159.194.", "162.159.195."],
  ["188.114.96.", "188.114.97.", "188.114.98.", "188.114.99."],
].flat();

export function isWarpEndpoint(addr, port) {
  if (typeof addr !== "string" || !WARP_V4.some((p) => addr.startsWith(p))) return false;
  const last = addr.slice(addr.lastIndexOf(".") + 1);
  if (!/^\d{1,3}$/.test(last) || Number(last) > 255) return false;
  // Only known WARP WireGuard UDP ports; odd ports may be filtered
  // (Shadowrocket handshake timeout) even if edge board lists them.
  return [2408, 500, 1701, 4500, 4443, 8095, 8443].includes(port);
}

/** Pick lowest-score valid edge from a freeport payload, else null. */
export function pickBestEdge(data) {
  const edges = Array.isArray(data?.edges) ? data.edges : [];
  let best = null;
  for (const e of edges) {
    if (!isWarpEndpoint(e?.addr, e?.port)) continue;
    const score = Number.isFinite(e.score) ? e.score : Infinity;
    if (!best || score < best.score) best = { addr: e.addr, port: e.port, score };
  }
  return best ? `${best.addr}:${best.port}` : null;
}

let cache = { at: 0, endpoint: null };
export function _resetEdgeCache() { cache = { at: 0, endpoint: null }; }

/** Best WARP endpoint "ip:port", or FALLBACK_ENDPOINT on any failure. */
export async function bestWarpEndpoint(fetchImpl = fetch, now = Date.now()) {
  if (cache.endpoint && now - cache.at < CACHE_MS) return cache.endpoint;
  try {
    const res = await fetchImpl(FREEPORT_URL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return FALLBACK_ENDPOINT;
    const endpoint = pickBestEdge(await res.json());
    if (!endpoint) return FALLBACK_ENDPOINT;
    cache = { at: now, endpoint };
    return endpoint;
  } catch {
    return FALLBACK_ENDPOINT;
  }
}
