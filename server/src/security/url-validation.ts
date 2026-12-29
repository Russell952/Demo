/**
 * SSRF-safe URL validation for browser navigation targets.
 * Scheme allowlist (http/https), no credentials, public-only hosts, no
 * encoded/private IP literals, no metadata hosts, no blocked ports.
 * Connection-time DNS checks are done by the browser network policy.
 */
import { isIP } from "net";
import { lookup } from "dns/promises";

const ALLOWED_SCHEMES = new Set(["http:", "https:"]);
const BLOCKED_PORTS = new Set([22, 23, 25, 53, 110, 143, 445, 873, 1080, 5432, 6379, 9200, 27017, 3389]);

function isPrivateV4(ip: string): boolean {
  const parts = ip.split(".").map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 192 && b === 0 && parts[2] === 2) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateV4(ip);
  if (version === 6) {
    const lower = ip.toLowerCase().replace(/[^0-9a-f:.]/g, "");
    const mapped = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateV4(mapped[1]);
    if (lower === "::1" || lower === "::" || lower === "0:0:0:0:0:0:0:1") return true;
    if (lower.startsWith("fe80") || lower.startsWith("fec") || lower.startsWith("fed") || lower.startsWith("fee")) return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (/^f[fde]/.test(lower)) return true;
    if (lower.startsWith("64:ff9b") || lower.startsWith("100:")) return true;
    if (lower.startsWith("::ffff:0:")) return true;
    const mappedHex = lower.match(/::ffff:([0-9a-f:]+)$/);
    if (mappedHex) {
      const groups = mappedHex[1].split(":").filter(Boolean);
      if (groups.length === 2) {
        const hi = parseInt(groups[0], 16);
        const lo = parseInt(groups[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          return isPrivateV4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
        }
      }
      return true;
    }
    const sixToFour = lower.match(/^2002:([0-9a-f]{4}):([0-9a-f]{4})/);
    if (sixToFour) {
      const a = parseInt(sixToFour[1], 16);
      const b = parseInt(sixToFour[2], 16);
      return isPrivateV4(`${(a >> 8) & 0xff}.${a & 0xff}.${(b >> 8) & 0xff}.${b & 0xff}`);
    }
    if (lower.startsWith("2001:0:")) return true;
    return false;
  }
  return false;
}

function looksLikeEncodedIp(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  if (/^0x[0-9a-f]+$/i.test(h)) return true;
  if (/^\d{8,}$/.test(h)) return true;
  if (/^\d+(\.\d+)*$/.test(h)) {
    const parts = h.split(".");
    const canonical =
      parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255 && !/^0\d/.test(p));
    return !canonical;
  }
  return false;
}

function isPrivateHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, "");
  if (h === "" || h === "localhost" || h.endsWith(".localhost") || h === "local") return true;
  if (
    h === "localhost.localdomain" ||
    h.endsWith(".internal") ||
    h.endsWith(".local") ||
    h.endsWith(".home.arpa") ||
    h.endsWith(".lan") ||
    h.endsWith(".intranet")
  ) return true;
  if (
    h === "metadata.goog" ||
    h === "metadata.google.internal" ||
    h === "metadata" ||
    h.endsWith(".internal.cloudapp.net") ||
    h === "instance-data"
  ) return true;
  if (!h.includes(".") && !/^\d+$/.test(h)) return true;
  return false;
}

export class UrlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UrlValidationError";
  }
}

export function validateApplicationUrl(raw: string): URL {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new UrlValidationError("URL is required");
  }
  if (raw.length > 2048) throw new UrlValidationError("URL exceeds maximum length");
  let trimmed = raw.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !trimmed.startsWith("//")) {
    trimmed = "https://" + trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UrlValidationError("URL is malformed");
  }
  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new UrlValidationError("Only http and https URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new UrlValidationError("URLs must not contain credentials");
  }
  const host = parsed.hostname;
  if (!host) throw new UrlValidationError("URL is missing a host");
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (isPrivateOrReservedIp(bareHost) || isPrivateHostname(host) || looksLikeEncodedIp(bareHost)) {
    throw new UrlValidationError("URL host is not a routable public address");
  }
  const port = parsed.port ? parseInt(parsed.port, 10) : parsed.protocol === "https:" ? 443 : 80;
  if (Number.isNaN(port) || port <= 0 || port > 65535 || BLOCKED_PORTS.has(port)) {
    throw new UrlValidationError("URL port is not allowed");
  }
  return parsed;
}

export async function isPubliclyRoutableHost(hostname: string): Promise<{ ok: boolean; addresses: string[] }> {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0) {
    return { ok: !isPrivateOrReservedIp(bare) && !looksLikeEncodedIp(bare), addresses: [bare] };
  }
  if (isPrivateHostname(bare)) return { ok: false, addresses: [] };
  try {
    const result = await lookup(bare, { all: true, verbatim: true });
    if (result.length === 0) return { ok: false, addresses: [] };
    const addresses = result.map((r) => r.address);
    return { ok: addresses.every((a) => !isPrivateOrReservedIp(a)), addresses };
  } catch {
    return { ok: false, addresses: [] };
  }
}

export function safeUrlError(err: unknown): string {
  if (err instanceof UrlValidationError) return `Invalid application URL: ${err.message}`;
  return "Invalid application URL";
}
