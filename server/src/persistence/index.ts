/**
 * Persistence factory.
 *   MONGODB_URI set  → MongoDB (durable; production)
 *   MONGODB_URI unset → in-memory (dev/tests; demos reset on restart)
 */
import { config, isProduction, isMongoConfigured } from "../config/index.js";
import type { DurableBackend } from "./types.js";
import { MongoPersistence } from "./mongo.js";

let instance: DurableBackend | null = null;

export async function createDurableBackend(): Promise<DurableBackend | null> {
  if (instance) return instance;
  if (isMongoConfigured()) {
    const mongo = new MongoPersistence(config.mongodbUri, config.mongodbDbName);
    try {
      await mongo.init();
      instance = mongo;
      console.log(`🗄️  Demo persistence: MongoDB (db=${config.mongodbDbName})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `MongoDB connection failed (db=${config.mongodbDbName}). Cause: ${msg}`
      );
    }
  } else if (isProduction) {
    throw new Error("MONGODB_URI is required in production");
  } else {
    console.log("🗄️  Demo persistence: in-memory (dev) — state resets on restart");
  }
  return instance;
}

export function setDurableBackend(p: DurableBackend | null): void {
  instance = p;
}
