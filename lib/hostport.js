// Strict host:port parsing shared by the server editor (admin.js)
// and Hiddify config builders (usque.js). One grammar, so an endpoint
// the editor accepts is applied exactly as entered — never silently
// mangled (port dropped, hostname ignored) at generation time.
import net from "node:net";

const HOST_RE = /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** Strict port: decimal digits only, no sign/decimal/leading zeros
 * ("0443", "443.0", "+443" are rejected, not normalised). */
export function strictPort(raw) {
  const s = typeof raw === "number" ? String(raw) : String(raw ?? "");
  if (!/^[1-9]\d{0,4}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 65535 ? n : null;
}

function validIpv4(host) {
  const parts = host.split(".");
  return parts.length === 4 && parts.every((p) =>
    /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

/** Parse "host:port" (IPv4, hostname, or [IPv6]:port).
 * Returns {host, port, endpoint} with endpoint exactly as entered
 * (surrounding whitespace trimmed), or null if invalid. */
export function parseHostPort(raw) {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  let host, portRaw;
  if (v.startsWith("[")) {
    const m = v.match(/^\[([^\]]+)\]:(.+)$/);
    if (!m || net.isIP(m[1]) !== 6) return null;
    host = `[${m[1]}]`; portRaw = m[2];
  } else {
    const i = v.lastIndexOf(":");
    if (i < 1) return null;
    host = v.slice(0, i); portRaw = v.slice(i + 1);
    if (host.includes(":") || host.includes("[") || host.includes("]")) return null;
    if (/^[0-9.]+$/.test(host)) {
      // Digits/dots only must be a real IPv4 — "999.1.1.1" is not a hostname.
      if (!validIpv4(host)) return null;
    } else if (!HOST_RE.test(host) || /\.\d+$/.test(host)) {
      return null; // bad labels, or numeric TLD (not a hostname)
    }
  }
  const port = strictPort(portRaw);
  if (!port) return null;
  return { host, port, endpoint: `${host}:${port}` };
}

/** Canonical "host:port" string, or null if invalid. */
export function validHostPort(raw) {
  return parseHostPort(raw)?.endpoint ?? null;
}
