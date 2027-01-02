/**
 * Fail the build loudly when the Chromium builds for patchright-core are
 * missing or cannot start. Run after install-browser.mjs, in the build step.
 *
 * A headless launch uses the Chromium headless shell, not the full Chromium
 * executable that chromium.executablePath() returns. Check both executables,
 * then launch headless to catch missing system libraries.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const env = { ...process.env };
if (process.env.RENDER && !env.PLAYWRIGHT_BROWSERS_PATH && env.HOME !== "/opt/render") {
  env.PLAYWRIGHT_BROWSERS_PATH = "/opt/render/.cache/ms-playwright";
}
if (env.PLAYWRIGHT_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = env.PLAYWRIGHT_BROWSERS_PATH;

const require = createRequire(import.meta.url);
const { chromium } = await import("patchright-core");
const { registry: registryModule } = require("patchright-core/lib/coreBundle");
const { registry } = registryModule;

const executables = {
  chromium: chromium.executablePath(),
  "chromium-headless-shell": registry.findExecutable("chromium-headless-shell").executablePath(),
};

for (const [name, executable] of Object.entries(executables)) {
  console.log(`[browser-check] Expected ${name} executable: ${executable}`);
  if (!executable || !existsSync(executable)) {
    console.error(`[browser-check] FAILED: ${name} is not installed at ${executable}`);
    console.error("[browser-check] Run: cd server && npm run browser:install");
    process.exit(1);
  }
}

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    timeout: 30_000,
  });
  console.log(`[browser-check] OK: Chromium headless shell launched (version ${browser.version()})`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error("[browser-check] FAILED: Chromium headless shell is installed but could not start.");
  console.error(message.slice(0, 1200));
  console.error("[browser-check] A missing system library (for example libnss3, libgbm1, libatk1.0-0, libcups2, libxkbcommon0, libasound2t64) causes this. See the README section 'Browser for video rendering'.");
  process.exit(1);
} finally {
  await browser?.close().catch(() => undefined);
}
