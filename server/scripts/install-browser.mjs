/**
 * Install the Chromium build that the installed patchright-core expects.
 *
 * patchright-core has no browser download on npm install, so the binary must
 * be installed separately. By default it goes to ~/.cache/ms-playwright, which
 * on Render is /opt/render/.cache/ms-playwright (the same path the server
 * looks in at run time). No extra environment variable is needed.
 *
 * On Render the build may run with a different HOME than the runtime user.
 * When RENDER is set and HOME is not /opt/render, the install is pointed at
 * /opt/render/.cache/ms-playwright so the runtime finds the binary.
 *
 * --with-deps is not used: Render native builds cannot install apt packages.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("patchright-core/package.json")), "cli.js");

const env = { ...process.env };
if (process.env.RENDER && !env.PLAYWRIGHT_BROWSERS_PATH && env.HOME !== "/opt/render") {
  env.PLAYWRIGHT_BROWSERS_PATH = "/opt/render/.cache/ms-playwright";
  console.log(`[browser-install] RENDER is set; installing to ${env.PLAYWRIGHT_BROWSERS_PATH}`);
}

console.log("[browser-install] Installing Chromium for patchright-core...");
const result = spawnSync(process.execPath, [cli, "install", "chromium"], { stdio: "inherit", env });
process.exit(result.status ?? 1);
