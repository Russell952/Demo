/**
 * Environment preload — loaded via `--import` before the main entry point.
 */
import { config } from "dotenv";
import { resolve } from "path";

// Load .env first (base), then .env.local (overrides). The server runs from
// server/, so the repo-root files are one level up.
config({ path: resolve(process.cwd(), "../.env") });
config({ path: resolve(process.cwd(), "../.env.local"), override: true });
config({ path: resolve(process.cwd(), ".env") });
