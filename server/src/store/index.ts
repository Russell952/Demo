/**
 * Data store facade.
 *
 * One Mongo collection `demos` holds every demo (plus a `users` collection
 * for accounts). Reads are served from an in-process cache hydrated at
 * startup; writes are applied to the cache and written through to Mongo.
 */
import type { Demo } from "@demo/shared";
import { emptyVideoInfo } from "@demo/shared";
import type { DurableBackend, StoredUser, UserRepository } from "../persistence/types.js";
import { memoryUsers, clearMemoryUsersForTest } from "../persistence/memory.js";
import { setDurableBackend } from "../persistence/index.js";

function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function now(): string {
  return new Date().toISOString();
}

const demos = new Map<string, Demo>();

let durableBackend: DurableBackend | null = null;
const durableChains = new Map<string, Promise<void>>();

function persistDemo(demo: Demo): void {
  if (!durableBackend) return;
  const backend = durableBackend;
  const prev = durableChains.get("demos") ?? Promise.resolve();
  const next = prev.then(
    () => backend.upsertDemo(demo),
    () => backend.upsertDemo(demo)
  );
  durableChains.set(
    "demos",
    next.then(
      () => undefined,
      (err) => {
        console.error("[store] durable write failed (demos):", err instanceof Error ? err.message : err);
      }
    )
  );
}

function persistDelete(id: string): void {
  if (!durableBackend) return;
  const backend = durableBackend;
  const prev = durableChains.get("demos") ?? Promise.resolve();
  const next = prev.then(
    () => backend.deleteDemo(id),
    () => backend.deleteDemo(id)
  );
  durableChains.set(
    "demos",
    next.then(
      () => undefined,
      (err) => {
        console.error("[store] durable delete failed (demos):", err instanceof Error ? err.message : err);
      }
    )
  );
}

export async function flushAll(): Promise<void> {
  await Promise.all(Array.from(durableChains.values()).map((p) => p.catch(() => undefined)));
}

export async function hydrate(): Promise<void> {
  if (!durableBackend) return;
  const all = await durableBackend.listDemos();
  demos.clear();
  for (const d of all) demos.set(d.id, d);
}

export function useDurableBackend(p: DurableBackend | null): void {
  durableBackend = p;
  setDurableBackend(p);
}

export function activeDurableBackend(): DurableBackend | null {
  return durableBackend;
}

/** Accounts always come from here: Mongo when configured, memory otherwise. */
export const storeUsers: UserRepository = {
  getUserByEmail: (email) => (durableBackend ? durableBackend.users : memoryUsers).getUserByEmail(email),
  getUserById: (id) => (durableBackend ? durableBackend.users : memoryUsers).getUserById(id),
  createUser: (email, hash) => (durableBackend ? durableBackend.users : memoryUsers).createUser(email, hash),
};

// ── Demos ──────────────────────────────────────────────────────────────────

export function createDemo(input: { url: string; goal: string; dismissPopups?: boolean; ownerId?: string }): Demo {
  const demo: Demo = {
    id: generateId("demo"),
    ...(input.ownerId ? { ownerId: input.ownerId } : {}),
    url: input.url,
    goal: input.goal,
    status: "queued",
    dismissPopups: input.dismissPopups !== false,
    steps: [],
    video: emptyVideoInfo(),
    error: null,
    createdAt: now(),
    updatedAt: now(),
  };
  demos.set(demo.id, demo);
  persistDemo(demo);
  return demo;
}

export function getDemo(id: string): Demo | undefined {
  return demos.get(id);
}

export function allDemos(): Demo[] {
  return Array.from(demos.values());
}

export function listDemosForOwner(ownerId: string): Demo[] {
  return Array.from(demos.values())
    .filter((d) => d.ownerId === ownerId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function updateDemo(id: string, patch: Partial<Demo>): Demo {
  const demo = demos.get(id);
  if (!demo) throw new Error(`Demo ${id} not found`);
  const updated: Demo = { ...demo, ...patch, updatedAt: now() };
  demos.set(id, updated);
  persistDemo(updated);
  return updated;
}

export function deleteDemo(id: string): boolean {
  if (!demos.has(id)) return false;
  demos.delete(id);
  persistDelete(id);
  return true;
}

export function __resetStoreForTests(): void {
  demos.clear();
  durableChains.clear();
  durableBackend = null;
  clearMemoryUsersForTest();
}

export type { StoredUser };
