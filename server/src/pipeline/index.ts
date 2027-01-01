/**
 * Demo pipeline:
 *   queued → planning → awaiting_approval → running → rendering → done|failed
 *
 * Planning opens the URL with Solari (no recording), signs in, closes popups,
 * reads the visible dashboard page, and asks the model for 5-10 steps. The
 * approved steps then run for real in a fresh recorded browser session. The
 * video starts at the dashboard marker: everything before it (login page,
 * cookie banner, email verification) is cut from the video. The rrweb replay
 * is saved, rendered to MP4, and can be re-rendered from the saved replay +
 * edits without a browser.
 *
 * Target-app login details live in the in-memory `credentials` map only.
 * They are never written to Mongo, logs, or API responses.
 */
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { Demo, DemoStep, VideoEdits } from "@demo/shared";
import { emptyVideoInfo, normalizeVideoEdits } from "@demo/shared";
import { createDemo, getDemo, updateDemo, flushAll } from "../store/index.js";
import { emit } from "../api/events.js";
import { openBrowser } from "../solari/browser.js";
import {
  DASHBOARD_WAIT_MS,
  describeLoginPage,
  dismissPopups,
  loginUrlFor,
  openAppPage,
  snapshotPage,
  tryLogin,
  waitForSignedInPage,
} from "../demo/page-actions.js";
import { proposeSteps } from "../ai/planner.js";
import { runSteps, toDemoSteps, type LoginCreds } from "../demo/runner.js";
import { renderReplayToMp4 } from "../video/render.js";
import { parseReplayNdjson } from "../video/timeline.js";
import { getArtifactStore } from "../artifact/index.js";
import { tryAcquireSlot, releaseSlot } from "../security/rate-limit.js";

// ── In-memory target-app credentials (never persisted) ─────────────────────

const credentials = new Map<string, LoginCreds>();

export function setLoginCredentials(demoId: string, creds: LoginCreds): void {
  credentials.set(demoId, { email: creds.email, password: creds.password });
  emit("progress", demoId, { message: "Login details received (kept in memory only)" });
}

export function getLoginCredentials(demoId: string): LoginCreds | null {
  return credentials.get(demoId) ?? null;
}

export function clearLoginCredentials(demoId: string): void {
  credentials.delete(demoId);
}

export function hasLoginCredentials(demoId: string): boolean {
  return credentials.has(demoId);
}

function errorMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 600);
}

function setStatus(demoId: string, status: Demo["status"], patch: Partial<Demo> = {}): Demo {
  const demo = updateDemo(demoId, { status, ...patch });
  emit("status", demoId, { status, error: demo.error });
  return demo;
}

function videoTitle(demo: Demo): { title: string; subtitle: string; url: string } {
  return {
    title: demo.goal.slice(0, 100),
    subtitle: `Recorded demo · ${new URL(demo.url).hostname}`,
    url: demo.url.slice(0, 90),
  };
}

// ── Planning ───────────────────────────────────────────────────────────────

export interface PlanningOptions {
  /** Test hook: use the local Chromium driver instead of Solari. */
  local?: boolean;
  /** True when the caller already acquired a concurrency slot. */
  slotAcquired?: boolean;
}

export async function startPlanning(demoId: string, opts: PlanningOptions = {}): Promise<void> {
  const demo = getDemo(demoId);
  if (!demo) return;
  let slotHeld = opts.slotAcquired === true;
  if (!slotHeld) {
    if (!tryAcquireSlot()) {
      setStatus(demoId, "failed", { error: "Too many demos are running. Try again in a moment." });
      emit("error", demoId, { error: "Too many demos are running. Try again in a moment." });
      return;
    }
    slotHeld = true;
  }
  try {
    setStatus(demoId, "planning", { error: null, steps: [] });
    emit("progress", demoId, { message: "Opening the app to read the dashboard" });
    const creds = getLoginCredentials(demoId);
    if (!creds) throw new Error("Login details are missing for this demo");
    const session = await openBrowser({ recording: false, local: opts.local });
    let snapshot;
    try {
      const page = session.page;
      // Go to the login page directly; login details were supplied.
      const loginUrl = loginUrlFor(demo.url);
      await openAppPage(page, loginUrl, { onProgress: (message) => emit("progress", demoId, { message }) });
      await new Promise((r) => setTimeout(r, 900));
      const pre = await dismissPopups(page);
      if (pre.clicked.length > 0) {
        emit("progress", demoId, { message: `Closed popups: ${pre.clicked.join(", ")}` });
      }
      emit("progress", demoId, { message: "Signing in to the app" });
      const loginResult = await tryLogin(page, creds.email, creds.password, { loginUrl });
      if (loginResult === "no_login_form") {
        const pageSeen = await describeLoginPage(page);
        emit("progress", demoId, { message: `No login form found. Page seen: ${pageSeen}` });
        throw new Error(
          `Could not find a login form on the page. Check the app link and login details. Page seen: ${pageSeen}`
        );
      }
      if (loginResult === "already_signed_in") {
        emit("progress", demoId, { message: "Already signed in; continuing from this page" });
      }
      // Wait for the app to leave the login page, so the snapshot and the plan
      // show the signed-in dashboard and never the login form.
      emit("progress", demoId, { message: "Waiting for the dashboard to load" });
      const onDashboard = await waitForSignedInPage(page, { waitMs: DASHBOARD_WAIT_MS, pollMs: 300 });
      if (!onDashboard) {
        const pageSeen = await describeLoginPage(page);
        emit("progress", demoId, { message: `Still on the login page after sign-in. Page seen: ${pageSeen}` });
        throw new Error(
          `The app did not leave the login page after sign-in. Check the login details. Page seen: ${pageSeen}`
        );
      }
      const post = await dismissPopups(page);
      if (post.clicked.length > 0) {
        emit("progress", demoId, { message: `Closed popups: ${post.clicked.join(", ")}` });
      }
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 500));
      snapshot = await snapshotPage(page);
    } finally {
      await session.close().catch(() => undefined);
    }
    emit("progress", demoId, { message: "Asking the model for 5 to 10 steps" });
    const planned = await proposeSteps(demo.goal, snapshot);
    const steps = toDemoSteps(planned);
    setStatus(demoId, "awaiting_approval", { steps });
    emit("planned", demoId, { steps });
    await flushAll();
  } catch (err) {
    const message = errorMessage(err);
    clearLoginCredentials(demoId);
    setStatus(demoId, "failed", { error: message });
    emit("error", demoId, { error: message });
    await flushAll();
  } finally {
    if (slotHeld) releaseSlot();
  }
}

// ── Run + initial render ───────────────────────────────────────────────────

/**
 * Approve the proposed steps once and start the real run. Returns the updated
 * demo immediately; the run continues in the background.
 */
export function approveDemo(demoId: string): { ok: true } | { ok: false; status: number; error: string } {
  const demo = getDemo(demoId);
  if (!demo) return { ok: false, status: 404, error: "Demo not found" };
  if (demo.status !== "awaiting_approval") {
    return { ok: false, status: 409, error: `Demo is ${demo.status}; steps can only be approved once while awaiting approval` };
  }
  if (demo.steps.length === 0) return { ok: false, status: 400, error: "No steps to run" };
  if (!tryAcquireSlot()) return { ok: false, status: 429, error: "Too many demos are running. Try again in a moment." };
  setStatus(demoId, "running", { error: null });
  void runAndRender(demoId).catch(async (err) => {
    // runAndRender handles its own errors; this is a last-resort guard.
    console.error(`[pipeline] unexpected error for ${demoId}:`, err);
    try {
      setStatus(demoId, "failed", { error: errorMessage(err) });
      emit("error", demoId, { error: errorMessage(err) });
    } catch {
      /* demo may be gone */
    }
    releaseSlot();
  });
  return { ok: true };
}

async function runAndRender(demoId: string): Promise<void> {
  let slotReleased = false;
  const release = () => {
    if (!slotReleased) {
      slotReleased = true;
      releaseSlot();
    }
  };
  try {
    const demo = getDemo(demoId);
    if (!demo) return;
    const creds = getLoginCredentials(demoId);
    const result = await runSteps({
      url: demo.url,
      goal: demo.goal,
      steps: demo.steps,
      dismissPopups: demo.dismissPopups,
      login: creds,
      onStep: (steps) => {
        updateDemo(demoId, { steps });
        emit("progress", demoId, { message: "Step progress saved" });
      },
      onEvent: (type, data) => emit(type, demoId, data),
    });
    updateDemo(demoId, { steps: result.steps });
    emit("progress", demoId, { message: "Run finished; preparing the replay" });

    if (!result.replay || result.replay.byteLength === 0) {
      throw new Error("No rrweb replay was returned for the browser session. The video cannot be rendered.");
    }
    const replayText = Buffer.from(result.replay).toString("utf-8");
    const replayInfo = parseReplayNdjson(replayText);
    const store = getArtifactStore();
    const replayKey = `demos/${demoId}/replay.ndjson`;
    await store.save(replayKey, Buffer.from(result.replay), "application/x-ndjson");

    // Everything before the dashboard marker is cut from the video.
    const dashboardAbs = Date.parse(result.dashboardAt);
    const recordFromMs = Number.isFinite(dashboardAbs)
      ? Math.max(0, Math.min(replayInfo.durationMs, dashboardAbs - replayInfo.firstTimestamp))
      : 0;

    const current = getDemo(demoId);
    if (!current) return;
    const video = {
      ...emptyVideoInfo(),
      ...current.video,
      replayKey,
      replayDurationMs: replayInfo.durationMs,
      recordFromMs,
      edits: current.video.edits ?? emptyVideoInfo().edits,
    };
    setStatus(demoId, "rendering", { steps: result.steps, video });
    await flushAll();

    const rendered = await renderAndStore(demoId, replayText, result.steps, video.edits, recordFromMs);
    const doneVideo = {
      ...video,
      key: rendered.key,
      duration: rendered.durationSec,
      updatedAt: new Date().toISOString(),
    };
    setStatus(demoId, "done", { video: doneVideo });
    emit("video_ready", demoId, { key: doneVideo.key, duration: doneVideo.duration, bytes: rendered.bytes });
    await flushAll();
  } catch (err) {
    const message = errorMessage(err);
    console.error(`[pipeline] demo ${demoId} failed:`, message);
    try {
      setStatus(demoId, "failed", { error: message });
      emit("error", demoId, { error: message });
      await flushAll();
    } catch {
      /* demo may be gone */
    }
  } finally {
    clearLoginCredentials(demoId);
    release();
  }
}

async function renderAndStore(
  demoId: string,
  replayText: string,
  steps: DemoStep[],
  edits: VideoEdits,
  recordFromMs: number | null,
  onProgress?: (fraction: number) => void
): Promise<{ key: string; durationSec: number; bytes: number }> {
  const demo = getDemo(demoId);
  if (!demo) throw new Error("Demo not found");
  const dir = await mkdtemp(join(tmpdir(), "demo-render-"));
  const outputPath = join(dir, "out.mp4");
  try {
    const meta = videoTitle(demo);
    const result = await renderReplayToMp4({
      replayNdjson: replayText,
      steps,
      edits,
      recordFromMs,
      ...meta,
      outputPath,
      onProgress,
    });
    const bytes = await readFile(outputPath);
    const key = `demos/${demoId}/video-${Date.now()}.mp4`;
    await getArtifactStore().save(key, bytes, "video/mp4");
    return { key, durationSec: Math.round(result.durationSec * 100) / 100, bytes: result.bytes };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ── Edit + re-render (no browser) ──────────────────────────────────────────

export function saveEdits(demoId: string, rawEdits: unknown): { ok: true } | { ok: false; status: number; error: string } {
  const demo = getDemo(demoId);
  if (!demo) return { ok: false, status: 404, error: "Demo not found" };
  if (!demo.video.replayKey) {
    return { ok: false, status: 409, error: "This demo has no saved replay to edit yet" };
  }
  if (demo.status === "planning" || demo.status === "running" || demo.status === "rendering") {
    return { ok: false, status: 409, error: "Wait for the current run to finish before editing" };
  }
  let edits: VideoEdits;
  try {
    edits = normalizeVideoEdits(rawEdits);
  } catch (err) {
    return { ok: false, status: 400, error: errorMessage(err) };
  }
  updateDemo(demoId, { video: { ...demo.video, edits } });
  emit("progress", demoId, { message: "Edits saved" });
  return { ok: true };
}

export function beginRerender(demoId: string): { ok: true } | { ok: false; status: number; error: string } {
  const demo = getDemo(demoId);
  if (!demo) return { ok: false, status: 404, error: "Demo not found" };
  if (!demo.video.replayKey) {
    return { ok: false, status: 409, error: "This demo has no saved replay to re-render" };
  }
  if (demo.status !== "done" && demo.status !== "failed") {
    return { ok: false, status: 409, error: `Cannot re-render while the demo is ${demo.status}` };
  }
  if (!tryAcquireSlot()) return { ok: false, status: 429, error: "Too many demos are running. Try again in a moment." };
  setStatus(demoId, "rendering", { error: null });
  void rerenderInBackground(demoId).catch(async (err) => {
    console.error(`[pipeline] re-render error for ${demoId}:`, err);
    try {
      setStatus(demoId, "failed", { error: errorMessage(err) });
      emit("error", demoId, { error: errorMessage(err) });
      await flushAll();
    } catch {
      /* demo may be gone */
    }
    releaseSlot();
  });
  return { ok: true };
}

async function rerenderInBackground(demoId: string): Promise<void> {
  let slotReleased = false;
  const release = () => {
    if (!slotReleased) {
      slotReleased = true;
      releaseSlot();
    }
  };
  try {
    const demo = getDemo(demoId);
    if (!demo) return;
    const replayKey = demo.video.replayKey;
    if (!replayKey) throw new Error("This demo has no saved replay to re-render");
    emit("progress", demoId, { message: "Loading the saved replay" });
    const replayBytes = await getArtifactStore().read(replayKey);
    if (!replayBytes) throw new Error("The saved replay could not be found in artifact storage");
    const replayText = replayBytes.toString("utf-8");
    const edits = demo.video.edits ?? emptyVideoInfo().edits;
    const recordFromMs = demo.video.recordFromMs ?? null;
    let lastEmit = 0;
    const rendered = await renderAndStore(demoId, replayText, demo.steps, edits, recordFromMs, (fraction) => {
      const now = Date.now();
      if (now - lastEmit > 2000) {
        lastEmit = now;
        emit("render_progress", demoId, { fraction: Math.round(fraction * 100) });
      }
    });
    const latest = getDemo(demoId);
    if (!latest) return;
    const video: Demo["video"] = {
      ...latest.video,
      key: rendered.key,
      duration: rendered.durationSec,
      edits,
      updatedAt: new Date().toISOString(),
    };
    setStatus(demoId, "done", { video, error: null });
    emit("video_ready", demoId, { key: video.key, duration: video.duration, bytes: rendered.bytes });
    await flushAll();
  } catch (err) {
    const message = errorMessage(err);
    console.error(`[pipeline] re-render failed for ${demoId}:`, message);
    try {
      setStatus(demoId, "failed", { error: message });
      emit("error", demoId, { error: message });
      await flushAll();
    } catch {
      /* demo may be gone */
    }
  } finally {
    release();
  }
}

/** Test helper: create a demo directly in the store (used by local E2E). */
export { createDemo };
