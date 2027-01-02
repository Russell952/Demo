/**
 * Install the Chromium builds that the installed patchright-core expects:
 * the full Chromium build and the Chromium headless shell. A headless launch
 * (`chromium.launch({ headless: true })`) uses the headless shell, so both
 * builds must be present.
 *
 * patchright-core has no browser download on npm install, so the binaries must
 * be installed separately. By default they go to ~/.cache/ms-playwright, which
 * on Render is /opt/render/.cache/ms-playwright (the same path the server
 * looks in at run time). No extra environment variable is needed.
 *
 * On Render the build may run with a different HOME than the runtime user.
 * When RENDER is set and HOME is not /opt/render, the install is pointed at
 * /opt/render/.cache/ms-playwright so the runtime finds the binaries.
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

for (const browser of ["chromium", "chromium-headless-shell"]) {
  console.log(`[browser-install] Installing ${browser} for patchright-core...`);
  const result = spawnSync(process.execPath, [cli, "install", browser], { stdio: "inherit", env });
  if (result.status !== 0) {
    console.error(`[browser-install] FAILED: could not install ${browser}`);
    process.exit(result.status ?? 1);
  }
}
