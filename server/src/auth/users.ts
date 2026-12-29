/**
 * User account service. Passwords are hashed with Node scrypt and verified in
 * constant time. Accounts come from the persistence repository (Mongo in
 * production, memory in dev/tests).
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { storeUsers, activeDurableBackend, __resetStoreForTests } from "../store/index.js";
import { clearMemoryUsersForTest } from "../persistence/memory.js";
import type { StoredUser } from "../persistence/types.js";
import { EmailAlreadyExistsError } from "../persistence/types.js";

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem?: number }
) => Promise<Buffer>;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  if (normalized.length < 3 || normalized.length > 254) return false;
  const at = normalized.indexOf("@");
  if (at <= 0 || at !== normalized.lastIndexOf("@")) return false;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (!local || local.length > 64) return false;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain);
}

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT_PARAMS);
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, nStr, rStr, pStr, saltHex, hashHex] = parts;
  const N = parseInt(nStr, 10);
  const r = parseInt(rStr, 10);
  const p = parseInt(pStr, 10);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  try {
    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    const actual = await scrypt(password, salt, expected.length, { N, r, p, maxmem: 64 * 1024 * 1024 });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function getUserByEmail(email: string): Promise<StoredUser | null> {
  return storeUsers.getUserByEmail(normalizeEmail(email));
}

export async function getUserById(id: string): Promise<StoredUser | null> {
  return storeUsers.getUserById(id);
}

export async function createUser(email: string, password: string): Promise<StoredUser> {
  const normalized = normalizeEmail(email);
  const passwordHash = await hashPassword(password);
  return storeUsers.createUser(normalized, passwordHash);
}

export { EmailAlreadyExistsError };

const idCacheTtlMs = 60_000;
const idCache = new Map<string, { userId: string; expiresAt: number }>();

export async function sessionUserExists(userId: string): Promise<boolean> {
  const cached = idCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return true;
  const user = await storeUsers.getUserById(userId);
  if (user) idCache.set(user.id, { userId: user.id, expiresAt: Date.now() + idCacheTtlMs });
  return !!user;
}

export function sessionUserExistsCached(userId: string): boolean {
  const cached = idCache.get(userId);
  return !!cached && cached.expiresAt > Date.now();
}

export function warmUserCache(userId: string): void {
  idCache.set(userId, { userId, expiresAt: Date.now() + idCacheTtlMs });
}

export function resetUserStore(): void {
  idCache.clear();
  if (!activeDurableBackend()) clearMemoryUsersForTest();
}

export async function preloadUsers(): Promise<void> {
  /* indexed lookups — nothing to warm */
}

export { __resetStoreForTests };
