/**
 * Email/password auth routes.
 *   POST /api/auth/signup  — create account + session
 *   POST /api/auth/login   — verify credentials + session
 *   POST /api/auth/logout  — clear cookie
 *   GET  /api/auth/me      — current user or 401
 */
import { Router, type Request, type Response } from "express";
import { authLimiter } from "../security/rate-limit.js";
import {
  createUser,
  EmailAlreadyExistsError,
  getUserByEmail,
  getUserById,
  isValidEmail,
  verifyPassword,
  warmUserCache,
} from "./users.js";
import {
  clearSessionCookie,
  createSessionToken,
  requireSameOrigin,
  sessionUserId,
  setSessionCookie,
} from "./session.js";

function safeUser(user: { id: string; email: string; createdAt: string }) {
  return { id: user.id, email: user.email, createdAt: user.createdAt };
}

function normalizeEmailInput(v: unknown): string {
  return typeof v === "string" ? v.trim().toLowerCase() : "";
}

export const authRouter = Router();

authRouter.post("/signup", authLimiter, requireSameOrigin, async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { email?: unknown; password?: unknown };
  const email = normalizeEmailInput(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !isValidEmail(email)) {
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }
  if (password.length > 200) {
    res.status(400).json({ error: "Password is too long" });
    return;
  }
  try {
    const user = await createUser(email, password);
    warmUserCache(user.id);
    setSessionCookie(res, createSessionToken(user.id));
    res.status(201).json({ user: safeUser(user) });
  } catch (err) {
    if (err instanceof EmailAlreadyExistsError) {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    throw err;
  }
});

authRouter.post("/login", authLimiter, requireSameOrigin, async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { email?: unknown; password?: unknown };
  const email = normalizeEmailInput(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password || !isValidEmail(email)) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }
  const user = await getUserByEmail(email);
  const ok = user ? await verifyPassword(password, user.passwordHash) : false;
  if (!user || !ok) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }
  warmUserCache(user.id);
  setSessionCookie(res, createSessionToken(user.id));
  res.status(200).json({ user: safeUser(user) });
});

authRouter.post("/logout", requireSameOrigin, (_req: Request, res: Response) => {
  clearSessionCookie(res);
  res.status(200).json({ ok: true });
});

authRouter.get("/me", async (req: Request, res: Response) => {
  const userId = sessionUserId(req);
  if (!userId) {
    clearSessionCookie(res);
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const user = await getUserById(userId);
  if (!user) {
    clearSessionCookie(res);
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  res.status(200).json({ user: safeUser(user) });
});
