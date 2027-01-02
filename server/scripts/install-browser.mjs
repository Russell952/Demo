/**
 * Install the Chromium builds and ffmpeg that the installed patchright-core
 * expects: the full Chromium build, the Chromium headless shell, and ffmpeg.
 * A headless launch (`chromium.launch({ headless: true })`) uses the headless
 * shell, so both builds must be present. Video rendering uses the ffmpeg build
 * from the same folders.
 *
 * patchright-core has no browser download on npm install, so the binaries must
 * be installed separately. By default they go to `<repo>/.playwright-browsers`,
 * inside the repo checkout, so the running server still has them after the
 * build step (Render only keeps the repo directory between build and runtime).
 * If PLAYWRIGHT_BROWSERS_PATH is set, it is used instead.
 *
 * --with-deps is not used: Render native builds cannot install apt packages.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("patchright-core/package.json")), "cli.js");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const env = { ...process.env };
if (!env.PLAYWRIGHT_BROWSERS_PATH) {
  env.PLAYWRIGHT_BROWSERS_PATH = join(repoRoot, ".playwright-browsers");
}
console.log(`[browser-install] Installing to ${env.PLAYWRIGHT_BROWSERS_PATH}`);

for (const browser of ["chromium", "chromium-headless-shell", "ffmpeg"]) {
  console.log(`[browser-install] Installing ${browser} for patchright-core...`);
  const result = spawnSync(process.execPath, [cli, "install", browser], { stdio: "inherit", env });
  if (result.status !== 0) {
    console.error(`[browser-install] FAILED: could not install ${browser}`);
    process.exit(result.status ?? 1);
  }
}
