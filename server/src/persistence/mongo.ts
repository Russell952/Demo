/**
 * MongoDB persistence (production).
 *
 * Collections:
 *   users  unique index on email (normalized at write time)
 *   demos  one document per demo, _id = demo id. Login credentials for the
 *          target app are NEVER written here (they live in server memory).
 */
import { MongoClient, type Db, type Collection, type Document, type MongoError } from "mongodb";
import type { Demo } from "@demo/shared";
import type { DurableBackend, StoredUser, UserRepository } from "./types.js";
import { EmailAlreadyExistsError } from "./types.js";

const dupKeyCodes = new Set([11000, 11001]);
function isDuplicateKeyError(err: unknown): boolean {
  const e = err as MongoError | null;
  return !!e && typeof e === "object" && dupKeyCodes.has(Number(e.code));
}

interface UserDoc {
  _id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

interface DemoDoc extends Document {
  _id: string;
  [key: string]: unknown;
}

export class MongoPersistence implements DurableBackend {
  readonly kind = "mongo" as const;
  private client: MongoClient | null = null;
  private db: Db | null = null;

  constructor(
    private readonly uri: string,
    private readonly dbName: string
  ) {}

  private async connect(): Promise<Db> {
    if (this.db) return this.db;
    this.client = new MongoClient(this.uri, {
      maxPoolSize: 10,
      minPoolSize: 1,
      serverSelectionTimeoutMS: 8_000,
      connectTimeoutMS: 8_000,
      socketTimeoutMS: 30_000,
      retryWrites: true,
      appName: "demo-api",
    });
    await this.client.connect();
    this.db = this.client.db(this.dbName);
    await this.db.collection("users").createIndex({ email: 1 }, { unique: true });
    await this.db.collection("demos").createIndex({ ownerId: 1, createdAt: -1 });
    return this.db;
  }

  private async usersCol(): Promise<Collection<UserDoc>> {
    return (await this.connect()).collection<UserDoc>("users");
  }

  public users: UserRepository = {
    getUserByEmail: async (email) => {
      const col = await this.usersCol();
      const doc = await col.findOne({ email: email.trim().toLowerCase() });
      return doc ? { id: doc._id, email: doc.email, passwordHash: doc.passwordHash, createdAt: doc.createdAt } : null;
    },
    getUserById: async (id) => {
      const col = await this.usersCol();
      const doc = await col.findOne({ _id: id });
      return doc ? { id: doc._id, email: doc.email, passwordHash: doc.passwordHash, createdAt: doc.createdAt } : null;
    },
    createUser: async (email, passwordHash) => {
      const normalized = email.trim().toLowerCase();
      const col = await this.usersCol();
      const user: UserDoc = {
        _id: `usr_${crypto.randomUUID()}`,
        email: normalized,
        passwordHash,
        createdAt: new Date().toISOString(),
      };
      try {
        await col.insertOne(user);
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new EmailAlreadyExistsError();
        throw err;
      }
      return { id: user._id, email: user.email, passwordHash: user.passwordHash, createdAt: user.createdAt };
    },
  };

  public async init(): Promise<void> {
    await this.connect();
  }

  public async close(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.client = null;
      this.db = null;
    }
  }

  public async upsertDemo(demo: Demo): Promise<void> {
    const db = await this.connect();
    const { id, ...rest } = demo;
    const doc: DemoDoc = { _id: id, ...rest, id };
    await db.collection<DemoDoc>("demos").replaceOne({ _id: id }, doc, { upsert: true });
  }

  public async deleteDemo(id: string): Promise<void> {
    const db = await this.connect();
    await db.collection<DemoDoc>("demos").deleteOne({ _id: id });
  }

  public async listDemos(): Promise<Demo[]> {
    const db = await this.connect();
    const docs = await db.collection<DemoDoc>("demos").find().toArray();
    return docs.map((d) => {
      const { _id, ...rest } = d;
      return { ...(rest as unknown as Demo), id: String(_id) };
    });
  }
}
