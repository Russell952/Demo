/**
 * Rate limiting + resource protection:
 *  - general API limiter, stricter create/run/auth limiters
 *  - a deployment-wide cap on concurrently running demos
 *  - SSE connection caps (global and per demo)
 */
import type { Request, Response } from "express";
import rateLimit, { ipKeyGenerator, MemoryStore, type Store } from "express-rate-limit";
import { config } from "../config/index.js";

const limiterStores: Store[] = [];
function newStore(): Store {
  const store = new MemoryStore();
  limiterStores.push(store);
  return store;
}

const json429 = (_req: Request, res: Response): void => {
  res.status(429).json({ error: "Too many requests. Slow down and retry later." });
};

function keyByIp(req: Request): string {
  return ipKeyGenerator(req.ip ?? "unknown");
}

export const generalLimiter = rateLimit({
  windowMs: config.rateLimit.general.windowMs,
  max: config.rateLimit.general.max,
  store: newStore(),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json429,
  keyGenerator: keyByIp,
});

export const createDemoLimiter = rateLimit({
  windowMs: config.rateLimit.createDemo.windowMs,
  max: config.rateLimit.createDemo.max,
  store: newStore(),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json429,
  keyGenerator: keyByIp,
});

export const runDemoLimiter = rateLimit({
  windowMs: config.rateLimit.runDemo.windowMs,
  max: config.rateLimit.runDemo.max,
  store: newStore(),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json429,
  keyGenerator: keyByIp,
});

export const authLimiter = rateLimit({
  windowMs: config.rateLimit.auth.windowMs,
  max: config.rateLimit.auth.max,
  store: newStore(),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json429,
  keyGenerator: keyByIp,
});

// ── Concurrent demo cap ─────────────────────────────────────────────────────

let runningDemos = 0;

export function tryAcquireSlot(): boolean {
  if (runningDemos >= config.maxConcurrentDemos) return false;
  runningDemos++;
  return true;
}

export function releaseSlot(): void {
  if (runningDemos > 0) runningDemos--;
}

export function runningCount(): number {
  return runningDemos;
}

// ── SSE connection caps ─────────────────────────────────────────────────────

let globalSseConnections = 0;
const ssePerDemo = new Map<string, number>();

export function tryAcquireSse(demoId: string): boolean {
  const per = ssePerDemo.get(demoId) ?? 0;
  if (globalSseConnections >= config.maxSseConnections) return false;
  if (per >= config.maxSsePerDemo) return false;
  globalSseConnections++;
  ssePerDemo.set(demoId, per + 1);
  return true;
}

export function releaseSse(demoId: string): void {
  if (globalSseConnections > 0) globalSseConnections--;
  const per = ssePerDemo.get(demoId) ?? 0;
  if (per <= 1) ssePerDemo.delete(demoId);
  else ssePerDemo.set(demoId, per - 1);
}

/** Test helper: reset all in-memory buckets and counters. */
export function resetRateLimits(): void {
  for (const store of limiterStores) void store.resetAll?.();
  runningDemos = 0;
  globalSseConnections = 0;
  ssePerDemo.clear();
}
