/**
 * Step runner: executes approved steps for real with Playwright against the
 * browser session. After each step it verifies from the page that the step
 * worked before moving on, and records startedAt/endedAt per step.
 *
 * Before step 1, optional login is attempted (in-memory credentials), and
 * cookie banners / email-verification modals are gently closed when
 * `dismissPopups` is on.
 */
import type { Page } from "patchright-core";
import type { DemoStep } from "@demo/shared";
import { openBrowser, type DemoBrowserSession } from "../solari/browser.js";
import {
  DASHBOARD_WAIT_MS,
  describeLoginPage,
  dismissPopups,
  loginUrlFor,
  openAppPage,
  snapshotPage,
  tryLogin,
  waitForSignedInPage,
} from "./page-actions.js";

export interface LoginCreds {
  email: string;
  password: string;
}

export interface RunInput {
  url: string;
  goal: string;
  steps: DemoStep[];
  dismissPopups: boolean;
  login?: LoginCreds | null;
  /** Persist intermediate step state (called at start and end of each step). */
  onStep?: (steps: DemoStep[]) => void | Promise<void>;
  onEvent?: (type: string, data: Record<string, unknown>) => void;
  /** Test hook: use the local Chromium driver instead of Solari. */
  local?: boolean;
}

export interface RunResult {
  steps: DemoStep[];
  replay: Uint8Array | null;
  replaySource: "solari" | "local";
  sessionId: string;
  /** ISO time when the dashboard was ready and recording started. */
  dashboardAt: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function locate(page: Page, target: string) {
  const t = target.trim();
  if (t.toLowerCase().startsWith("text=")) {
    let text = t.slice(5).trim();
    if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
      text = text.slice(1, -1);
    }
    return page.getByText(text, { exact: false });
  }
  return page.locator(t);
}

interface PageState {
  url: string;
  text: string;
  scrollY: number;
  dialogs: number;
}

async function readState(page: Page): Promise<PageState> {
  const url = page.url();
  const text = await page.locator("body").innerText({ timeout: 3_000 }).catch(() => "");
  const scrollY = await page.evaluate(() => window.scrollY).catch(() => 0);
  const dialogs = await page
    .locator('[role="dialog"], dialog[open], [aria-modal="true"], .modal.show, .modal.open')
    .count()
    .catch(() => 0);
  return { url, text, scrollY, dialogs };
}

async function executeAction(page: Page, step: DemoStep): Promise<void> {
  const value = step.value ?? "";
  switch (step.action) {
    case "click":
      await locate(page, step.target).first().click({ timeout: 8_000 });
      break;
    case "type": {
      const field = locate(page, step.target).first();
      await field.click({ timeout: 5_000 }).catch(() => undefined);
      await field.fill(value, { timeout: 8_000 });
      break;
    }
    case "select":
      await locate(page, step.target).first().selectOption(value, { timeout: 8_000 });
      break;
    case "wait": {
      const ms = Math.min(15_000, Math.max(50, parseInt(value || "1000", 10) || 1000));
      if (step.target && step.target !== "page") {
        await page.locator(step.target).first().waitFor({ state: "visible", timeout: ms });
      } else {
        await sleep(ms);
      }
      break;
    }
    case "scroll": {
      const px = parseInt(value || "400", 10) || 400;
      if (step.target && step.target !== "page") {
        await locate(page, step.target).first().scrollIntoViewIfNeeded({ timeout: 5_000 });
      } else {
        await page.mouse.wheel(0, px);
      }
      await sleep(250);
      break;
    }
  }
}

/** Lowercase text with all whitespace runs collapsed to one space. */
export function normalizeVisibleText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** First real line of visible page text (usually the heading), for messages. */
function firstVisibleLine(text: string): string {
  for (const line of text.split(/\n+/)) {
    const clean = line.replace(/\s+/g, " ").trim();
    if (clean) return clean.slice(0, 100);
  }
  return "";
}

async function verifyStep(
  page: Page,
  step: DemoStep,
  before: PageState,
  opts: { waitMs?: number } = {}
): Promise<{ ok: boolean; note: string }> {
  // 1. Explicit expectation: visible text that should appear on the page, or
  //    a selector (written as "selector:...") taken from the page snapshot.
  if (step.verify) {
    const waitMs = opts.waitMs ?? 5_000;
    const raw = step.verify.trim();
    if (raw.startsWith("selector:")) {
      const selector = raw.slice("selector:".length).trim();
      const visible = () => locate(page, selector).first().isVisible().catch(() => false);
      const deadline = Date.now() + waitMs;
      let shown = selector !== "" && (await visible());
      while (!shown && Date.now() < deadline) {
        await sleep(250);
        shown = selector !== "" && (await visible());
      }
      if (shown) return { ok: true, note: `Verified: "${selector}" is visible on the page` };
      // Check once more after a fresh snapshot.
      const snapshot = await snapshotPage(page).catch(() => null);
      if (selector !== "" && (await visible())) {
        return { ok: true, note: `Verified: "${selector}" is visible on the page` };
      }
      const state = await readState(page);
      const line = firstVisibleLine(snapshot?.text ?? state.text);
      const where = line ? `The page shows "${line}".` : "The page shows no visible text.";
      return { ok: false, note: `Expected element "${selector || raw}" did not appear on the page. ${where}` };
    }
    const needle = normalizeVisibleText(raw);
    const matches = (text: string) => needle.length > 0 && normalizeVisibleText(text).includes(needle);
    const deadline = Date.now() + waitMs;
    let state = await readState(page);
    while (!matches(state.text) && Date.now() < deadline) {
      await sleep(250);
      state = await readState(page);
    }
    if (matches(state.text)) return { ok: true, note: `Verified: "${raw}" is visible on the page` };
    // The text is still missing: take a fresh snapshot and check once more.
    const snapshot = await snapshotPage(page).catch(() => null);
    if (snapshot && matches(snapshot.text)) {
      return { ok: true, note: `Verified: "${raw}" is visible on the page` };
    }
    const line = firstVisibleLine(snapshot?.text ?? state.text);
    const where = line ? `The page shows "${line}".` : "The page shows no visible text.";
    return { ok: false, note: `Expected text "${raw}" did not appear on the page. ${where}` };
  }

  // 2. Action-specific checks.
  switch (step.action) {
    case "type": {
      const actual = await locate(page, step.target).first().inputValue({ timeout: 3_000 }).catch(() => null);
      if (actual === (step.value ?? "")) return { ok: true, note: `Field contains "${step.value ?? ""}"` };
      return { ok: false, note: `Field value is ${JSON.stringify(actual)}, expected ${JSON.stringify(step.value ?? "")}` };
    }
    case "select": {
      const actual = await locate(page, step.target).first().inputValue({ timeout: 3_000 }).catch(() => null);
      if (actual === (step.value ?? "")) return { ok: true, note: `Selected "${actual}"` };
      const label = await locate(page, step.target)
        .first()
        .evaluate((el: HTMLSelectElement) => el.selectedOptions?.[0]?.text?.trim() ?? "")
        .catch(() => "");
      if (label && label.toLowerCase() === (step.value ?? "").toLowerCase()) {
        return { ok: true, note: `Selected "${label}"` };
      }
      return { ok: false, note: `Select value is ${JSON.stringify(actual)}${label ? ` (${label})` : ""}, expected ${JSON.stringify(step.value ?? "")}` };
    }
    case "wait":
      return { ok: true, note: step.target && step.target !== "page" ? `"${step.target}" became visible` : `Waited ${step.value ?? "1000"}ms` };
    case "scroll": {
      const after = await readState(page);
      const moved = after.scrollY !== before.scrollY;
      return { ok: true, note: moved ? `Page scrolled to y=${Math.round(after.scrollY)}` : "Scrolled target into view" };
    }
    case "click": {
      // Wait briefly for the page to react (URL, text, dialog, or target).
      const deadline = Date.now() + 2_000;
      let changed = false;
      let targetGone = false;
      let after: PageState = before;
      while (Date.now() < deadline) {
        await sleep(250);
        after = await readState(page);
        if (after.url !== before.url || after.text !== before.text || after.dialogs !== before.dialogs) {
          changed = true;
          break;
        }
        const visible = await locate(page, step.target).first().isVisible().catch(() => false);
        if (!visible) {
          targetGone = true;
          break;
        }
      }
      if (changed) {
        const what = after.url !== before.url ? "page navigated" : after.dialogs !== before.dialogs ? "dialog opened/closed" : "page content changed";
        return { ok: true, note: `Verified: ${what} after click` };
      }
      if (targetGone) return { ok: true, note: "Verified: clicked control closed or disappeared" };
      return { ok: false, note: "No visible page change detected after click" };
    }
  }
  return { ok: false, note: "Unknown step action" };
}

export { verifyStep };

/** How long to wait for a step target before the run fails. */
export const STEP_TARGET_WAIT_MS = 4_000;
/** Fail a step clearly when it produces no result within this time. */
export const STEP_STUCK_MS = 45_000;

/**
 * Wait a short time for the step target to be visible. When it is not on the
 * page, throw a clear error with the real page state (same style as the
 * verify error) so the run fails quickly instead of hanging.
 */
export async function requireStepTarget(
  page: Page,
  step: DemoStep,
  waitMs = STEP_TARGET_WAIT_MS
): Promise<void> {
  const target = step.target.trim();
  const needsTarget =
    step.action === "click" ||
    step.action === "type" ||
    step.action === "select" ||
    (step.action === "scroll" && target !== "" && target !== "page");
  if (!needsTarget) return;
  const found = await locate(page, step.target)
    .first()
    .waitFor({ state: "visible", timeout: waitMs })
    .then(() => true)
    .catch(() => false);
  if (found) return;
  const snapshot = await snapshotPage(page).catch(() => null);
  const text = snapshot?.text ?? (await page.locator("body").innerText({ timeout: 2_000 }).catch(() => ""));
  const line = firstVisibleLine(text);
  const where = line ? `The page shows "${line}".` : "The page shows no visible text.";
  throw new Error(`Step "${step.label}" could not find "${step.target}" on the page. ${where}`);
}

async function runOneStep(page: Page, step: DemoStep): Promise<DemoStep> {
  const before = await readState(page).catch(() => ({ url: page.url(), text: "", scrollY: 0, dialogs: 0 }));
  const startedAt = new Date().toISOString();
  let ok = false;
  let note = "";
  try {
    await executeAction(page, step);
    // Let the page settle a little before verification.
    await sleep(200);
    const verdict = await verifyStep(page, step, before);
    ok = verdict.ok;
    note = verdict.note;
  } catch (err) {
    ok = false;
    note = `Action failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 240)}`;
  }
  const endedAt = new Date().toISOString();
  return { ...step, ok, note, startedAt, endedAt };
}

/** Run one step, but fail clearly when the step appears stuck. */
async function runStepWithStuckGuard(page: Page, step: DemoStep, timeoutMs = STEP_STUCK_MS): Promise<DemoStep> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      describeLoginPage(page)
        .catch(() => page.url())
        .then((pageSeen) => {
          reject(
            new Error(
              `The run appears stuck on step "${step.label}" after ${Math.round(timeoutMs / 1000)} seconds. Page seen: ${pageSeen}`
            )
          );
        });
    }, timeoutMs);
  });
  try {
    return await Promise.race([runOneStep(page, step), stuck]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runSteps(input: RunInput): Promise<RunResult> {
  const session: DemoBrowserSession = await openBrowser({ recording: true, local: input.local });
  const page = session.page;
  let steps: DemoStep[] = input.steps.map((s) => ({
    ...s,
    ok: null,
    note: null,
    startedAt: null,
    endedAt: null,
  }));
  const emit = (type: string, data: Record<string, unknown>) => input.onEvent?.(type, data);
  const persist = async () => {
    await input.onStep?.(steps.map((s) => ({ ...s })));
  };

  let runError: unknown = null;
  let dashboardAt = new Date().toISOString();
  try {
    emit("progress", { message: "Opening the app in the browser" });
    // With login details, go to the login page directly instead of the app root.
    const hasLogin = Boolean(input.login?.email && input.login.password);
    const loginUrl = hasLogin ? loginUrlFor(input.url) : null;
    await openAppPage(page, loginUrl ?? input.url, { onProgress: (message) => emit("progress", { message }) });
    await sleep(800);

    if (input.dismissPopups) {
      emit("progress", { message: "Checking for cookie banners" });
      const pre = await dismissPopups(page);
      if (pre.clicked.length > 0) {
        emit("progress", { message: `Closed popups: ${pre.clicked.join(", ")}` });
      }
    }

    if (input.login?.email && input.login.password) {
      emit("progress", { message: "Signing in to the app" });
      const loginResult = await tryLogin(page, input.login.email, input.login.password, {
        loginUrl: loginUrl ?? undefined,
      });
      if (loginResult === "no_login_form") {
        const pageSeen = await describeLoginPage(page);
        emit("progress", { message: `No login form found. Page seen: ${pageSeen}` });
        throw new Error(
          `Could not find a login form on the page. Check the app link and login details. Page seen: ${pageSeen}`
        );
      }
      emit("progress", {
        message: loginResult === "already_signed_in" ? "Already signed in; continuing from this page" : "Signed in",
      });
    }

    if (input.dismissPopups) {
      emit("progress", { message: "Checking for cookie banners and email verification" });
      const popups = await dismissPopups(page);
      if (popups.clicked.length > 0) {
        emit("progress", { message: `Closed popups: ${popups.clicked.join(", ")}` });
      }
      await sleep(400);
    }

    // Wait until the login form is gone and the app has left the login page.
    if (hasLogin) {
      emit("progress", { message: "Waiting for the dashboard to load" });
      const onDashboard = await waitForSignedInPage(page, { waitMs: DASHBOARD_WAIT_MS, pollMs: 300 });
      if (!onDashboard) {
        const pageSeen = await describeLoginPage(page);
        throw new Error(
          `The app did not leave the login page after sign-in. Check the login details. Page seen: ${pageSeen}`
        );
      }
    }

    // The dashboard is ready now. Start recording here so the login page,
    // cookie banner, and email-verification prompt never appear in the video.
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
    await sleep(600);
    dashboardAt = new Date().toISOString();
    await session.startRecording().catch(() => undefined);
    emit("progress", { message: "Recording starts at the dashboard" });
    await sleep(300);

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      // Record the start time before the action so the video caption lines up.
      step.startedAt = new Date().toISOString();
      emit("step_started", { stepId: step.id, index: i, label: step.label });
      await persist();
      try {
        // A missing target fails the run quickly with the real page state.
        await requireStepTarget(page, step);
      } catch (err) {
        const note = err instanceof Error ? err.message : String(err);
        const endedAt = new Date().toISOString();
        const failed: DemoStep = { ...step, ok: false, note, endedAt };
        steps = steps.map((s) => (s.id === step.id ? failed : s));
        emit("step_completed", {
          stepId: failed.id,
          index: i,
          ok: false,
          note,
          startedAt: failed.startedAt,
          endedAt,
        });
        await persist();
        throw new Error(note);
      }
      const result = await runStepWithStuckGuard(page, step);
      steps = steps.map((s) => (s.id === step.id ? result : s));
      emit("step_completed", {
        stepId: result.id,
        index: i,
        ok: result.ok,
        note: result.note,
        startedAt: result.startedAt,
        endedAt: result.endedAt,
      });
      await persist();
    }

    // Let rrweb flush its batched events before closing the session.
    await sleep(1_200);
  } catch (err) {
    runError = err;
  } finally {
    emit("progress", { message: "Closing the browser and collecting the recording" });
    var replay: Uint8Array | null = await session.closeAndGetReplay().catch((closeErr) => {
      console.warn("[runner] close/get replay failed:", closeErr instanceof Error ? closeErr.message : closeErr);
      return null;
    });
  }
  if (runError) throw runError;
  return {
    steps,
    replay,
    replaySource: input.local === true || session.id.startsWith("local_") ? "local" : "solari",
    sessionId: session.id,
    dashboardAt,
  };
}

/** Small helper used by the pipeline to map planned steps to demo steps. */
export function toDemoSteps(
  planned: Array<{ label: string; action: DemoStep["action"]; target: string; value: string | null; verify: string | null }>
): DemoStep[] {
  return planned.map((p, i) => ({
    id: `step_${i + 1}`,
    ...p,
    ok: null,
    note: null,
    startedAt: null,
    endedAt: null,
  }));
}

export { snapshotPage };
