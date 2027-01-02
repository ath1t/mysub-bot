// Re-configure an existing subscription's FPWG endpoints from a
// fresh device probe (Thio 2027-01-02): same key, same link, new
// best edges. MYWG profile stays on default endpoints + scanner;
// FPWG MASQUE endpoint/cfdef and Shadowrocket wg authority move to
// the device-best edges. Pure block rewriting — caller persists.
import { validMasqueEdge, validWgEdge } from "./freeport.js";

const edgeStr = (e) => `${e.addr}:${e.port}`;

/** Rewrite FPWG endpoints in stored copy blocks.
 * blocks: [{kind:"masque"|"wg", content}] (combined subscription:
 * masque block = MYWG+FPWG lines, wg block = MYWG+FPWG lines).
 * edges: {masque:{h3,h2}|null, wg:{addr,port}|null} device-best.
 * Returns new blocks, or null if nothing could be re-configured. */
export function reconfigureBlocks(blocks, edges) {
  if (!Array.isArray(blocks) || !blocks.length) return null;
  const masque = edges?.masque?.h3 && validMasqueEdge(edges.masque.h3)
    ? { h3: edges.masque.h3,
        h2: validMasqueEdge(edges.masque.h2) ? edges.masque.h2 : edges.masque.h3 }
    : null;
  const wg = validWgEdge(edges?.wg) ? edges.wg : null;
  if (!masque && !wg) return null;
  let changed = false;
  const out = blocks.map((b) => {
    if (b.kind === "masque" && masque) {
      const lines = String(b.content).split("\n");
      const idx = lines.map((l, i) => l.startsWith("masque://") ? i : -1)
        .filter((i) => i >= 0);
      if (!idx.length) return b;
      // FPWG is the 2nd profile; a lone profile is re-configured too.
      const target = idx.length > 1 ? idx[1] : idx[0];
      try {
        const u = new URL(lines[target]);
        u.searchParams.set("endpoint", edgeStr(masque.h3));
        u.searchParams.set("cfdef", edgeStr(masque.h2));
        lines[target] = u.toString();
        changed = true;
        return { ...b, content: lines.join("\n") };
      } catch { return b; }
    }
    if (b.kind === "wg" && wg) {
      const lines = String(b.content).split("\n");
      const idx = lines.map((l, i) => l.startsWith("wg://") ? i : -1)
        .filter((i) => i >= 0);
      if (!idx.length) return b;
      const target = idx.length > 1 ? idx[1] : idx[0];
      const next = lines[target].replace(/^wg:\/\/[^/?#]+/,
        `wg://${edgeStr(wg)}`);
      if (next !== lines[target]) { lines[target] = next; changed = true; }
      return { ...b, content: lines.join("\n") };
    }
    return b;
  });
  return changed ? out : null;
}

export function endpointLabel(edges, source) {
  const parts = [];
  if (edges?.masque?.h3) parts.push(`MASQUE ${edgeStr(edges.masque.h3)}`);
  if (edges?.wg) parts.push(`WG ${edgeStr(edges.wg)}`);
  return `${source}${parts.length ? " " + parts.join(" · ") : ""}`.slice(0, 80);
}
