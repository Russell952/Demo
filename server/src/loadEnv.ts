/**
 * Environment preload — loaded via `--import` before the main entry point.
 */
import { config } from "dotenv";
import { resolve } from "path";
import { fileURLToPath } from "url";

// Load .env first (base), then .env.local (overrides). The server runs from
// server/, so the repo-root files are one level up.
config({ path: resolve(process.cwd(), "../.env") });
config({ path: resolve(process.cwd(), "../.env.local"), override: true });
config({ path: resolve(process.cwd(), ".env") });

// Default browser folder: inside the repo checkout, so the builds survive
// between the Render build step and the running server. Must be set before
// patchright-core is imported anywhere.
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve(
    fileURLToPath(new URL("../..", import.meta.url)),
    ".playwright-browsers"
  );
}
