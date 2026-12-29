/**
 * API authentication + ownership.
 *
 * Two credential types, both resolving to a stable owner id:
 *   1. Bearer API token (DEMO_API_TOKEN / DEMO_API_TOKENS comma-separated).
 *   2. Signed HttpOnly session cookie (browser accounts).
 * DEMO_ALLOW_ANONYMOUS=true (dev only) disables auth for local testing.
 */
import { randomBytes, createHmac, timingSafeEqual } from "crypto";
import type { NextFunction, Request, Response } from "express";
import { config, isProduction } from "../config/index.js";
import { sessionUserId } from "../auth/session.js";

const tokenOwnerById = new Map<string, string>();

function ownerForToken(token: string): string {
  return `tok_${createHmac("sha256", "demo-owner-id").update(token).digest("hex").slice(0, 16)}`;
}

(function initTokens(): void {
  const raw = config.apiTokens;
  if (raw.length === 0) {
    if (!isProduction) {
      const dev = `dev_${randomBytes(24).toString("hex")}`;
      tokenOwnerById.set(dev, "dev");
      console.log(`\n🔓 Demo dev API token (not for production):\n   ${dev}\n`);
    }
    return;
  }
  for (const token of raw) tokenOwnerById.set(token, ownerForToken(token));
})();

export function registerTokenForTesting(token: string): void {
  if (process.env.NODE_ENV === "production") return;
  if (!tokenOwnerById.has(token)) tokenOwnerById.set(token, ownerForToken(token));
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHmac("sha256", "demo-auth").update(a).digest();
  const hb = createHmac("sha256", "demo-auth").update(b).digest();
  return ha.length === hb.length && timingSafeEqual(ha, hb);
}

function authenticateSync(req: Request): string | null {
  if (config.allowAnonymous) return "anonymous";
  const header = req.headers.authorization;
  if (header && header.startsWith("Bearer ")) {
    const token = header.slice(7).trim();
    if (token) {
      for (const [known] of tokenOwnerById) {
        if (safeEqual(token, known)) return tokenOwnerById.get(known)!;
      }
    }
  }
  const sessionSub = sessionUserId(req);
  if (sessionSub && sessionUserExistsCached(sessionSub)) return sessionSub;
  return null;
}

let sessionUserExistsAsync: (userId: string) => Promise<boolean> = async () => false;
let sessionUserExistsCachedFn: (userId: string) => boolean = () => false;

export function setSessionUserChecker(
  fn: (userId: string) => Promise<boolean>,
  cached?: (userId: string) => boolean
): void {
  sessionUserExistsAsync = fn;
  if (cached) sessionUserExistsCachedFn = cached;
}

function sessionUserExistsCached(userId: string): boolean {
  return sessionUserExistsCachedFn(userId);
}

export interface AuthedRequest extends Request {
  ownerId?: string;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const syncOwner = authenticateSync(req);
  if (syncOwner !== null) {
    (req as AuthedRequest).ownerId = syncOwner;
    next();
    return;
  }
  const sessionSub = sessionUserId(req);
  if (!sessionSub || config.allowAnonymous) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="demo-api"');
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  sessionUserExistsAsync(sessionSub)
    .then((exists) => {
      if (exists) {
        (req as AuthedRequest).ownerId = sessionSub;
        next();
      } else {
        res.setHeader("WWW-Authenticate", 'Bearer realm="demo-api"');
        res.status(401).json({ error: "Authentication required" });
      }
    })
    .catch(() => {
      res.setHeader("WWW-Authenticate", 'Bearer realm="demo-api"');
      res.status(401).json({ error: "Authentication required" });
    });
}

export function ownerIdOf(req: Request): string {
  return (req as AuthedRequest).ownerId ?? "";
}
