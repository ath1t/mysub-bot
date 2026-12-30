// Freeport edge-board API client — used as-is, unmodified.
// Upstream: mhammaddawudi/freeport (AGPL-3.0). We do NOT embed/copy
// any Freeport code; we only fetch its public edge-board API and use
// the returned edge values verbatim. Credit in README + bot caption.
import net from "node:net";

export const FREEPORT_API = "https://freeport-edge-board.freeport-mhd.workers.dev/v1/edges";
export const FREEPORT_UPSTREAM = "https://github.com/mhammaddawudi/freeport";

// MASQUE edges live in 162.159.198.0/23. Anything else is rejected
// (poisoned/misrouted response must never reach a config).
export function validMasqueEdge(e) {
  if (!e || net.isIP(String(e.addr || "")) !== 4) return false;
  const [a, b, c] = String(e.addr).split(".").map(Number);
  if (!(a === 162 && b === 159 && (c === 198 || c === 199))) return false;
  return Number.isInteger(e.port) && e.port >= 1 && e.port <= 65535;
}

export function pickBestEdge(payload) {
  const edges = Array.isArray(payload?.edges) ? payload.edges : [];
  return edges.find(validMasqueEdge) || null; // API returns best-first
}

async function fetchEdges(proto, fetchImpl) {
  const res = await fetchImpl(`${FREEPORT_API}?p=${proto}&ip=4`,
    { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  return pickBestEdge(await res.json());
}

/** Best Freeport MASQUE edges, verbatim. Null fields on API failure
 * (caller falls back to default MASQUE endpoints). */
export async function fetchFreeportMasqueEdges(fetchImpl = fetch) {
  const [h3, h2] = await Promise.all([
    fetchEdges("masque-h3", fetchImpl).catch(() => null),
    fetchEdges("masque-h2", fetchImpl).catch(() => null),
  ]);
  if (!h3 && !h2) return null;
  return { h3, h2 };
}
