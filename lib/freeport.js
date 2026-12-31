// Freeport edge-board API client — used as-is, unmodified.
// We do NOT embed/copy any Freeport code; we only fetch its public
// edge-board API and use the returned edge values verbatim.
import net from "node:net";

export const FREEPORT_API = "https://freeport-edge-board.freeport-mhd.workers.dev/v1/edges";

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

// WireGuard edges live in 162.159.192.0/22 + 188.114.96.0/22.
export function validWgEdge(e) {
  if (!e || net.isIP(String(e.addr || "")) !== 4) return false;
  const [a, b, c] = String(e.addr).split(".").map(Number);
  const ok = (a === 162 && b === 159 && c >= 192 && c <= 195) ||
    (a === 188 && b === 114 && c >= 96 && c <= 99);
  return ok && Number.isInteger(e.port) && e.port >= 1 && e.port <= 65535;
}

async function fetchEdges(proto, fetchImpl, valid = validMasqueEdge) {
  // 2 attempts x 3.5s: one transient failure must not lose Freeport,
  // and the pair must stay well inside the function time budget.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchImpl(`${FREEPORT_API}?p=${proto}&ip=4`,
        { signal: AbortSignal.timeout(3500) });
      if (res.ok) {
        const edges = (await res.json())?.edges;
        const hit = (Array.isArray(edges) ? edges : []).find(valid);
        if (hit) return hit;
      }
    } catch { /* retry once, then caller default fallback */ }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

/** Best Freeport WireGuard edge, verbatim. Null on API failure
 * (caller falls back to 162.159.192.1:2408). */
export async function fetchFreeportWgEdge(fetchImpl = fetch) {
  return fetchEdges("wireguard", fetchImpl, validWgEdge).catch(() => null);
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
