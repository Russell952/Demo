/**
 * Stateless signed sessions for browser accounts.
 * Format: `v1.<base64url(payload)>.<base64url(hmac-sha256(payload))>`
 */
import { createHmac, timingSafeEqual } from "crypto";
import type { NextFunction, Request, Response } from "express";
import { config, isProduction } from "../config/index.js";

export const SESSION_COOKIE = "demo_session";

interface SessionPayload {
  sub: string;
  iat: number;
  exp: number;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(data: string): string {
  return createHmac("sha256", config.sessionSecret).update(data).digest("base64url");
}

export function createSessionToken(userId: string): string {
  if (!config.sessionSecret) throw new Error("DEMO_SESSION_SECRET is not configured");
  const payload: SessionPayload = {
    sub: userId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + config.sessionTtlHours * 3600,
  };
  const body = base64url(JSON.stringify(payload));
  return `v1.${body}.${sign(body)}`;
}

export function verifySessionToken(token: string | undefined | null): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const [, body, sig] = parts;
  try {
    const expected = Buffer.from(sign(body));
    const provided = Buffer.from(sig);
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf-8")) as SessionPayload;
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const pair of header.split(";")) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function sessionUserId(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  return verifySessionToken(cookies[SESSION_COOKIE]);
}

export function sameSiteForEnvironment(isProd: boolean): "lax" | "none" {
  return isProd ? "none" : "lax";
}

export function sessionCookieOptions(): {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax" | "none";
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: sameSiteForEnvironment(isProduction),
    path: "/",
    maxAge: config.sessionTtlHours * 3600 * 1000,
  };
}

export function setSessionCookie(res: Response, token: string): void {
  const opts = sessionCookieOptions();
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    `Path=${opts.path}`,
    `Max-Age=${Math.floor(opts.maxAge / 1000)}`,
    "HttpOnly",
    `SameSite=${opts.sameSite === "none" ? "None" : "Lax"}`,
    ...(opts.secure ? ["Secure"] : []),
  ];
  const existing = res.getHeader("Set-Cookie");
  const list = Array.isArray(existing) ? existing : existing ? [String(existing)] : [];
  res.setHeader("Set-Cookie", [...list, attrs.join("; ")]);
}

export function clearSessionCookie(res: Response): void {
  const opts = sessionCookieOptions();
  const attrs = [
    `${SESSION_COOKIE}=`,
    `Path=${opts.path}`,
    "Max-Age=0",
    "HttpOnly",
    `SameSite=${opts.sameSite === "none" ? "None" : "Lax"}`,
    ...(opts.secure ? ["Secure"] : []),
  ];
  const existing = res.getHeader("Set-Cookie");
  const list = Array.isArray(existing) ? existing : existing ? [String(existing)] : [];
  res.setHeader("Set-Cookie", [...list, attrs.join("; ")]);
}

/** CSRF defense in depth for state-changing requests. */
export function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const origin = req.headers.origin;
  if (!origin) return next(); // non-browser client
  const allowed = config.corsOrigin
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  let host = "";
  try {
    host = new URL(origin).host;
  } catch {
    // malformed origin falls through to deny
  }
  if (allowed.includes(origin) || host === (req.headers.host ?? "")) return next();
  res.status(403).json({ error: "Cross-origin request rejected" });
}
