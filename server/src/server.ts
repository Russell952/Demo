/**
 * Demo server entry point.
 */
import { existsSync } from "fs";
import { createRequire } from "module";
import { config, defaultBrowsersPath, validateConfig } from "./config/index.js";
import { buildApp } from "./app.js";
import { closeAllClients } from "./solari/client.js";
import { preloadUsers } from "./auth/users.js";
import { createDurableBackend } from "./persistence/index.js";
import { useDurableBackend, hydrate, flushAll, allDemos, updateDemo } from "./store/index.js";

const app = buildApp();

/** Demos that were mid-flight when the process stopped can never finish. */
function recoverOrphanedDemos(): void {
  for (const demo of allDemos()) {
    if (demo.status === "planning" || demo.status === "running" || demo.status === "rendering") {
      updateDemo(demo.id, {
        status: "failed",
        error: "The server restarted before this demo finished. Start a new demo to run it again.",
      });
      console.warn(`[recovery] marked demo ${demo.id} failed after restart`);
    }
  }
}

/** Log the browser folder once and stop early if the headless shell is missing. */
function checkBrowsersForVideo(): void {
  const browsersDir = process.env.PLAYWRIGHT_BROWSERS_PATH || defaultBrowsersPath();
  const require = createRequire(import.meta.url);
  const { registry: registryModule } = require("patchright-core/lib/coreBundle");
  const shellPath: string = registryModule.registry
    .findExecutable("chromium-headless-shell")
    .executablePath();
  console.log(`🖥️  Browsers folder: ${browsersDir}`);
  console.log(`🖥️  Chromium headless shell: ${shellPath}`);
  if (!existsSync(shellPath)) {
    console.error(
      `❌ Video rendering cannot work: Chromium headless shell is missing at ${shellPath}. Run "npm run browser:install" and redeploy.`
    );
    process.exit(1);
  }
}

async function main() {
  checkBrowsersForVideo();
  try {
    validateConfig();
  } catch (e) {
    console.warn("⚠️  Config warning:", (e as Error).message);
    console.warn("   Some features (Solari, model planning, storage) will not work until configured.");
  }

  try {
    const backend = await createDurableBackend();
    useDurableBackend(backend);
    await hydrate();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`❌ Persistence initialization failed: ${msg}`);
    if (process.env.NODE_ENV === "production") process.exit(1);
  }

  await preloadUsers();
  recoverOrphanedDemos();

  app.listen(config.port, "0.0.0.0", () => {
    console.log(`🎬 Demo server running on http://0.0.0.0:${config.port}`);
  });
}

async function gracefulShutdown(signal: string) {
  console.log(`${signal} received — shutting down...`);
  try {
    await flushAll();
  } catch {
    /* best-effort */
  }
  await closeAllClients();
  process.exit(0);
}

process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void gracefulShutdown("SIGINT"));

void main();
