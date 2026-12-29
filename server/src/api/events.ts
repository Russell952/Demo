/**
 * SSE event emitter for demo progress.
 * Clients subscribe to /api/demos/:id/events.
 */
import type { Response } from "express";

export interface DemoEvent {
  type: string;
  demoId: string;
  data: Record<string, unknown>;
  timestamp: string;
}

const subscribers = new Map<string, Set<Response>>();

export function subscribe(demoId: string, res: Response): void {
  if (!subscribers.has(demoId)) subscribers.set(demoId, new Set());
  subscribers.get(demoId)!.add(res);
  res.on("close", () => {
    subscribers.get(demoId)?.delete(res);
    if (subscribers.get(demoId)?.size === 0) subscribers.delete(demoId);
  });
}

export function emit(type: string, demoId: string, data: Record<string, unknown>): void {
  const event: DemoEvent = { type, demoId, data, timestamp: new Date().toISOString() };
  const subs = subscribers.get(demoId);
  if (!subs || subs.size === 0) return;
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of subs) {
    try {
      res.write(payload);
    } catch {
      subs.delete(res);
    }
  }
}

export function subscriberCount(demoId: string): number {
  return subscribers.get(demoId)?.size ?? 0;
}
