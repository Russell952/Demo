/**
 * Local end-to-end proof of the Demo pipeline (no Solari key, no model key):
 *
 *   1. Serve a local test app with a login form, a cookie banner with
 *      "Reject optional", an email-verification modal with "Later", and
 *      forms that add a client, add a project, and show a board.
 *   2. Run real steps with the runner against local headless Chromium with an
 *      injected rrweb recorder (recording on). The runner logs in, dismisses
 *      popups, executes click/type/select/wait/scroll, and verifies each step.
 *   3. Render the captured rrweb NDJSON replay to an MP4 with the real video
 *      renderer (headless browser + ffmpeg).
 *   4. Save edits (caption, removed step, trim) and render a second MP4 from
 *      the saved replay, without running the browser.
 *
 * Output files are written to ../demo-out/.
 */
import { createServer } from "http";
import { spawnSync } from "child_process";
import { mkdir, stat } from "fs/promises";
import { resolve } from "path";
import type { AddressInfo } from "net";
import type { DemoStep, VideoEdits } from "@demo/shared";
import { runSteps } from "../src/demo/runner.js";
import { renderReplayToMp4 } from "../src/video/render.js";

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Acme Demo App</title>
<style>
  body { margin:0; font-family: Arial, Helvetica, sans-serif; background:#f4f6fb; color:#14213d; }
  header { background:#14213d; color:#fff; padding:16px 28px; font-weight:700; }
  main { max-width: 860px; margin: 24px auto; padding: 0 20px; }
  section { background:#fff; border:1px solid #d9e0ee; border-radius:10px; padding:18px 20px; margin-bottom:18px; }
  h2 { margin:0 0 12px; font-size:20px; }
  input, select { padding:9px 10px; border:1px solid #b9c4da; border-radius:6px; font-size:15px; margin-right:8px; }
  button { padding:9px 14px; border:0; border-radius:6px; background:#1d4ed8; color:#fff; font-weight:600; cursor:pointer; }
  button.secondary { background:#475569; }
  ul { margin:12px 0 0; padding-left:20px; }
  #cookie-banner { position:fixed; left:0; right:0; bottom:0; background:#0f172a; color:#fff; padding:14px 24px; display:flex; gap:12px; align-items:center; z-index:50; }
  #cookie-banner button.reject { background:#16a34a; }
  #verify-modal { position:fixed; inset:0; background:rgba(15,23,42,.55); display:flex; align-items:center; justify-content:center; z-index:60; }
  #verify-modal .box { background:#fff; border-radius:10px; padding:24px; width:360px; text-align:center; }
  .hidden { display:none !important; }
  .spacer { height: 1200px; }
</style></head>
<body>
<header>Acme Studio</header>
<main>
  <section id="login-screen">
    <h2>Sign in</h2>
    <input id="login-email" type="email" placeholder="Email" autocomplete="username">
    <input id="login-password" type="password" placeholder="Password">
    <button id="login-submit" type="submit">Sign in</button>
  </section>
  <div id="app" class="hidden">
    <section>
      <h2>Clients</h2>
      <input id="client-name" placeholder="Client name">
      <button id="add-client">Add client</button>
      <ul id="clients"></ul>
    </section>
    <section>
      <h2>Projects</h2>
      <input id="project-name" placeholder="Project name">
      <select id="project-client">
        <option value="">Choose client</option>
        <option value="acme">Acme Ltd</option>
        <option value="beta">Beta Co</option>
      </select>
      <button id="add-project">Add project</button>
      <ul id="projects"></ul>
    </section>
    <section>
      <button id="show-board" class="secondary">Show board</button>
      <div id="board" class="hidden" style="margin-top:14px">
        <h2>Project board</h2>
        <div id="board-columns" style="display:flex; gap:16px">
          <div><strong>Clients</strong><ul id="board-clients"></ul></div>
          <div><strong>Projects</strong><ul id="board-projects"></ul></div>
        </div>
      </div>
    </section>
    <div class="spacer"></div>
  </div>
</main>
<div id="verify-modal" class="hidden">
  <div class="box" role="dialog" aria-modal="true">
    <h2>Verify your email</h2>
    <p>We sent a link to your email. Verify now or later.</p>
    <button id="verify-resend">Resend email</button>
    <button id="verify-later">Later</button>
  </div>
</div>
<div id="cookie-banner" class="hidden">
  <span>We use cookies to improve your experience.</span>
  <button id="cookie-accept">Accept all</button>
  <button id="cookie-reject" class="reject">Reject optional</button>
</div>
<script>
  window.__clicks = [];
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (t && t.id) window.__clicks.push(t.id);
  });
  document.getElementById("login-submit").addEventListener("click", function () {
    var email = document.getElementById("login-email").value;
    var pass = document.getElementById("login-password").value;
    if (!email || !pass) return;
    document.getElementById("login-screen").classList.add("hidden");
    document.getElementById("app").classList.remove("hidden");
    document.getElementById("verify-modal").classList.remove("hidden");
    document.getElementById("cookie-banner").classList.remove("hidden");
  });
  document.getElementById("verify-later").addEventListener("click", function () {
    document.getElementById("verify-modal").classList.add("hidden");
  });
  document.getElementById("cookie-reject").addEventListener("click", function () {
    document.getElementById("cookie-banner").classList.add("hidden");
  });
  document.getElementById("cookie-accept").addEventListener("click", function () {
    document.getElementById("cookie-banner").classList.add("hidden");
  });
  function addItem(listId, text) {
    var li = document.createElement("li");
    li.textContent = text;
    document.getElementById(listId).appendChild(li);
  }
  document.getElementById("add-client").addEventListener("click", function () {
    var input = document.getElementById("client-name");
    var name = input.value.trim();
    if (!name) return;
    addItem("clients", name);
    document.getElementById("board-clients");
    input.value = "";
  });
  document.getElementById("add-project").addEventListener("click", function () {
    var nameInput = document.getElementById("project-name");
    var sel = document.getElementById("project-client");
    var name = nameInput.value.trim();
    var label = sel.options[sel.selectedIndex].text;
    if (!name || !sel.value) return;
    addItem("projects", name + " — " + label);
    nameInput.value = "";
  });
  document.getElementById("show-board").addEventListener("click", function () {
    var board = document.getElementById("board");
    board.classList.remove("hidden");
    var clients = Array.from(document.querySelectorAll("#clients li")).map(function (li) { return li.textContent; });
    var projects = Array.from(document.querySelectorAll("#projects li")).map(function (li) { return li.textContent; });
    document.getElementById("board-clients").innerHTML = "";
    document.getElementById("board-projects").innerHTML = "";
    clients.forEach(function (c) { addItem("board-clients", c); });
    projects.forEach(function (p) { addItem("board-projects", p); });
  });
</script>
</body></html>`;

function startTestSite(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      if (req.url === "/" || req.url?.startsWith("/?")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(PAGE);
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolvePromise({
        url: `http://127.0.0.1:${port}/`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function probeVideo(file: string): string {
  const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
  const result = spawnSync(
    ffprobe,
    [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=codec_name,width,height,r_frame_rate,pix_fmt",
      "-show_entries", "format=duration,size",
      "-of", "default=noprint_wrappers=1",
      file,
    ],
    { encoding: "utf-8" }
  );
  if (result.error) return "ffprobe not available; skipped metadata probe";
  if (result.status !== 0) throw new Error(`ffprobe failed: ${result.stderr}`);
  return result.stdout.trim().replace(/\n/g, " ");
}

function makeStep(
  id: string,
  label: string,
  action: DemoStep["action"],
  target: string,
  value: string | null,
  verify: string | null
): DemoStep {
  return { id, label, action, target, value, verify, ok: null, note: null, startedAt: null, endedAt: null };
}

async function main() {
  const site = await startTestSite();
  console.log(`Test site: ${site.url}`);
  try {
    const steps: DemoStep[] = [
      makeStep("step_1", "Type the client name Acme Ltd", "type", "#client-name", "Acme Ltd", null),
      makeStep("step_2", "Add the client", "click", "#add-client", null, "Acme Ltd"),
      makeStep("step_3", "Type the project name Website Redesign", "type", "#project-name", "Website Redesign", null),
      makeStep("step_4", "Choose the client Acme Ltd", "select", "#project-client", "acme", null),
      makeStep("step_5", "Add the project", "click", "#add-project", null, "Website Redesign"),
      makeStep("step_6", "Show the project board", "click", "#show-board", null, "Project board"),
      makeStep("step_7", "Wait for the board to settle", "wait", "page", "700", null),
      makeStep("step_8", "Scroll down the board", "scroll", "page", "320", null),
    ];

    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const result = await runSteps({
      url: site.url,
      goal: "sign in, add a client, add a project, show the board",
      steps,
      dismissPopups: true,
      login: { email: "demo@example.com", password: "not-a-real-password" },
      local: true,
      onEvent: (type, data) => events.push({ type, data }),
    });

    const progress = events.filter((e) => e.type === "progress").map((e) => String(e.data.message ?? ""));
    console.log("Run progress:");
    for (const line of progress) console.log(`  - ${line}`);

    const popupLine = progress.filter((m) => m.startsWith("Closed popups:")).join(" | ");
    if (!popupLine) throw new Error("Expected popup dismissal to click Reject optional and Later");
    if (!popupLine.includes("Reject optional")) throw new Error(`Expected Reject optional to be preferred: ${popupLine}`);
    if (!popupLine.includes("Later")) throw new Error(`Expected email modal Later to be clicked: ${popupLine}`);
    if (popupLine.includes("Accept all")) throw new Error(`Accept all should not be clicked: ${popupLine}`);
    if (!progress.some((m) => m.includes("Signed in"))) throw new Error("Expected the login form to be filled");
    if (!progress.some((m) => m === "Recording starts at the dashboard")) {
      throw new Error("Expected recording to start at the dashboard");
    }

    console.log("Step results:");
    for (const s of result.steps) {
      console.log(`  ${s.id} [${s.action}] ok=${s.ok} — ${s.note}`);
      if (s.ok !== true) throw new Error(`Step ${s.id} did not verify: ${s.note}`);
      if (!s.startedAt || !s.endedAt) throw new Error(`Step ${s.id} is missing startedAt/endedAt`);
      if (Date.parse(s.endedAt) < Date.parse(s.startedAt)) throw new Error(`Step ${s.id} ended before it started`);
    }
    if (!result.replay || result.replay.byteLength === 0) throw new Error("Runner returned no rrweb replay");
    const ndjson = Buffer.from(result.replay).toString("utf-8");
    const lineCount = ndjson.split("\n").filter(Boolean).length;
    console.log(`Replay: ${result.replay.byteLength} bytes, ${lineCount} rrweb events, source=${result.replaySource}`);

    const firstEvent = JSON.parse(ndjson.split("\n").find((l) => l.trim())!) as { timestamp?: number };
    const firstEventMs = firstEvent?.timestamp ?? 0;
    const dashboardMs = Date.parse(result.dashboardAt);
    if (firstEventMs < dashboardMs - 100) {
      throw new Error("Replay contains events from before the dashboard start");
    }
    const recordFromMs = Math.max(0, dashboardMs - firstEventMs);

    const outDir = resolve(process.cwd(), "../demo-out");
    await mkdir(outDir, { recursive: true });

    const edits0: VideoEdits = { captions: {}, removedStepIds: [], trimStart: 0, trimEnd: null };
    const out1 = resolve(outDir, "local-e2e-full.mp4");
    const t1 = Date.now();
    const render1 = await renderReplayToMp4({
      replayNdjson: ndjson,
      steps: result.steps,
      edits: edits0,
      recordFromMs,
      title: "Add a client, add a project, show the board",
      subtitle: "Local end-to-end test · 127.0.0.1",
      url: site.url,
      outputPath: out1,
    });
    console.log(
      `Rendered full video in ${((Date.now() - t1) / 1000).toFixed(1)}s: ${render1.durationSec.toFixed(2)}s, ${render1.frames} frames, ${render1.width}x${render1.height}@${render1.fps}, ${render1.bytes} bytes`
    );
    console.log(`  ffprobe: ${probeVideo(out1)}`);
    console.log(`  file: ${out1}`);
    await stat(out1);

    // Edit and re-render from the saved replay (no browser run).
    const edits1: VideoEdits = {
      captions: { step_2: "Edited caption: Acme Ltd is now a client", step_6: "Edited caption: open the project board" },
      removedStepIds: ["step_4"],
      trimStart: 0.4,
      trimEnd: 0.4,
    };
    const out2 = resolve(outDir, "local-e2e-edited.mp4");
    const t2 = Date.now();
    const render2 = await renderReplayToMp4({
      replayNdjson: ndjson,
      steps: result.steps,
      edits: edits1,
      recordFromMs,
      title: "Add a client, add a project, show the board",
      subtitle: "Edited re-render from saved replay",
      url: site.url,
      outputPath: out2,
    });
    console.log(
      `Rendered edited video in ${((Date.now() - t2) / 1000).toFixed(1)}s: ${render2.durationSec.toFixed(2)}s, ${render2.frames} frames, ${render2.width}x${render2.height}@${render2.fps}, ${render2.bytes} bytes`
    );
    console.log(`  ffprobe: ${probeVideo(out2)}`);
    console.log(`  file: ${out2}`);
    await stat(out2);

    if (render1.width !== 1920 || render1.height !== 1080 || render1.fps !== 30) {
      throw new Error("Unexpected video geometry");
    }
    if (render2.frames >= render1.frames) {
      throw new Error("Expected edited re-render to be shorter (removed step + trims)");
    }
    console.log("E2E OK: runner verified all steps, replay captured, MP4 rendered, edited re-render produced.");
  } finally {
    await site.close();
  }
}

main().catch((err) => {
  console.error("E2E FAILED:", err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
