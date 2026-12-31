import type { Demo } from "@demo/shared";

/** Email/password account record. `passwordHash` NEVER leaves this layer. */
export interface StoredUser {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

/** Thrown when signup hits a unique-email conflict. */
export class EmailAlreadyExistsError extends Error {
  constructor() {
    super("An account with this email already exists");
    this.name = "EmailAlreadyExistsError";
  }
}

export interface UserRepository {
  getUserByEmail(email: string): Promise<StoredUser | null>;
  getUserById(id: string): Promise<StoredUser | null>;
  createUser(email: string, passwordHash: string): Promise<StoredUser>;
}

/**
 * Durable backend (MongoDB). Users are read directly through the repository;
 * demos flow through the store cache with write-through into `demos`.
 */
export interface DurableBackend {
  readonly kind: "mongo";
  users: UserRepository;
  init(): Promise<void>;
  close(): Promise<void>;
  upsertDemo(demo: Demo): Promise<void>;
  deleteDemo(id: string): Promise<void>;
  listDemos(): Promise<Demo[]>;
}
