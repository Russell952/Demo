/**
 * Page helpers that only do what a user would do: read the visible page,
 * optionally sign in with the provided credentials, and gently close cookie
 * banners (preferring "Reject optional") and email-verification modals
 * (preferring "Later"). The target app is never modified.
 */
import type { Page } from "patchright-core";

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: Array<{
    selector: string;
    tag: string;
    text: string;
    type?: string;
    placeholder?: string;
    ariaLabel?: string;
    href?: string;
  }>;
}

/** Read the visible page: title, visible text, and interactable elements. */
export async function snapshotPage(page: Page): Promise<PageSnapshot> {
  // The server runs through tsx (esbuild), which keeps function names by wrapping
  // named inner functions in a `__name` helper. That helper exists only on the
  // server, so a callback sent to the browser must find it defined in the page.
  await page.evaluate("globalThis.__name = globalThis.__name || ((fn) => fn)");
  return page.evaluate(() => {
    const isVisible = (el: Element): boolean => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const s = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
    };
    const esc = (v: string): string => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const unique = (sel: string): boolean => {
      try {
        return document.querySelectorAll(sel).length === 1;
      } catch {
        return false;
      }
    };
    const pathFor = (el: Element): string => {
      const parts: string[] = [];
      let cur: Element | null = el;
      for (let depth = 0; cur && cur !== document.documentElement && depth < 4; depth++) {
        const tag = cur.tagName.toLowerCase();
        let idx = 1;
        let sib: Element | null = cur;
        while ((sib = sib.previousElementSibling)) {
          if (sib.tagName === cur.tagName) idx++;
        }
        parts.unshift(`${tag}:nth-of-type(${idx})`);
        cur = cur.parentElement;
      }
      return parts.join(" > ");
    };
    const selectorFor = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.getAttribute("id");
      if (id && unique(`#${CSS.escape(id)}`)) return `#${CSS.escape(id)}`;
      const testId = el.getAttribute("data-testid");
      if (testId) {
        const sel = `${tag}[data-testid="${esc(testId)}"]`;
        if (unique(sel)) return sel;
      }
      const name = el.getAttribute("name");
      if (name) {
        const sel = `${tag}[name="${esc(name)}"]`;
        if (unique(sel)) return sel;
      }
      const aria = el.getAttribute("aria-label");
      if (aria) {
        const sel = `${tag}[aria-label="${esc(aria)}"]`;
        if (unique(sel)) return sel;
      }
      if (tag === "input" || tag === "textarea") {
        const placeholder = el.getAttribute("placeholder");
        if (placeholder) {
          const sel = `${tag}[placeholder="${esc(placeholder)}"]`;
          if (unique(sel)) return sel;
        }
        const type = el.getAttribute("type");
        if (type) {
          const sel = `${tag}[type="${esc(type)}"]`;
          if (unique(sel)) return sel;
        }
      }
      const text = ((el as HTMLElement).innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (text && text.length <= 60) {
        const sel = `text="${esc(text)}"`;
        try {
          // Only use a text selector when the text identifies one control.
          const all = Array.from(document.querySelectorAll("a, button, [role='button'], [role='link']"));
          const same = all.filter((n) => ((n as HTMLElement).innerText || "").replace(/\s+/g, " ").trim() === text);
          if (same.length === 1) return sel;
        } catch {
          /* fall through to CSS path */
        }
      }
      return pathFor(el);
    };

    const elements: Array<{
      selector: string;
      tag: string;
      text: string;
      type?: string;
      placeholder?: string;
      ariaLabel?: string;
      href?: string;
    }> = [];
    const nodes = document.querySelectorAll(
      'a, button, input, select, textarea, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [contenteditable="true"]'
    );
    for (const el of Array.from(nodes)) {
      if (elements.length >= 90) break;
      if (!isVisible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const input = el as HTMLInputElement;
      const rawText = ((el as HTMLElement).innerText || input.value || "").replace(/\s+/g, " ").trim();
      const item: {
        selector: string;
        tag: string;
        text: string;
        type?: string;
        placeholder?: string;
        ariaLabel?: string;
        href?: string;
      } = {
        selector: selectorFor(el),
        tag,
        text: rawText.slice(0, 60),
      };
      if (tag === "input" || tag === "textarea" || tag === "select") {
        item.type = el.getAttribute("type") || tag;
        const ph = el.getAttribute("placeholder");
        if (ph) item.placeholder = ph;
      }
      const aria = el.getAttribute("aria-label");
      if (aria) item.ariaLabel = aria;
      const href = el.getAttribute("href");
      if (href) item.href = href.slice(0, 160);
      elements.push(item);
    }
    const bodyText = ((document.body && (document.body as HTMLElement).innerText) || "")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 7000);
    return {
      url: location.href,
      title: document.title,
      text: bodyText,
      elements,
    };
  }) as Promise<PageSnapshot>;
}

/**
 * Open the target app and wait while a sleeping host (for example a Render
 * free service) wakes up. A timed-out load, a network error, an HTTP 5xx
 * answer (502/503/504), or the host's sleeping page starts another attempt
 * until the app answers or the total wait runs out.
 */
export const APP_WAKE_TOTAL_WAIT_MS = 150_000;
const APP_WAKE_RETRY_DELAY_MS = 5_000;
const APP_WAKE_ATTEMPT_TIMEOUT_MS = 30_000;
export const APP_NOT_AWAKE_ERROR = "The app did not wake up in time. Wait a minute and try again.";

const sleepingTextRe =
  /(waking up|wake up|sleeping|spin(ning)? up|starting up|starting the service|application loading|loading your app|bad gateway|service unavailable|gateway time-?out|temporarily unavailable|taking longer than usual|no response from)/i;

export interface OpenAppOptions {
  /** Test hook: total time to wait for the app to wake up. */
  totalWaitMs?: number;
  /** Test hook: pause between attempts. */
  retryDelayMs?: number;
  /** Test hook: per-attempt navigation timeout. */
  attemptTimeoutMs?: number;
  onProgress?: (message: string) => void;
}

/** True when the page looks like a host sleeping / gateway error page. */
async function looksAsleep(page: Page): Promise<boolean> {
  try {
    const password = page.locator('input[type="password"]').first();
    if ((await password.count()) > 0 && (await password.isVisible().catch(() => false))) return false;
    const text = ((await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "")) || "")
      .replace(/\s+/g, " ")
      .trim();
    const title = (await page.title().catch(() => "")) || "";
    if (!text && !title) return false;
    if (text.length > 2_000) return false;
    return sleepingTextRe.test(text) || sleepingTextRe.test(title);
  } catch {
    return false;
  }
}

export async function openAppPage(page: Page, url: string, opts: OpenAppOptions = {}): Promise<void> {
  const totalWaitMs = opts.totalWaitMs ?? APP_WAKE_TOTAL_WAIT_MS;
  const retryDelayMs = opts.retryDelayMs ?? APP_WAKE_RETRY_DELAY_MS;
  const attemptTimeoutMs = opts.attemptTimeoutMs ?? APP_WAKE_ATTEMPT_TIMEOUT_MS;
  const deadline = Date.now() + totalWaitMs;
  let wakeAnnounced = false;
  let lastStillWaitingAt = 0;
  for (;;) {
    const remaining = deadline - Date.now();
    const timeout = Math.max(1_000, Math.min(attemptTimeoutMs, remaining));
    let asleepReason: string | null = null;
    try {
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout });
      const status = response ? response.status() : 0;
      if (status >= 500) {
        asleepReason = `HTTP ${status}`;
      } else {
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
        if (!(await looksAsleep(page))) return;
        asleepReason = "sleeping page";
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      asleepReason = /timeout/i.test(text) ? "page load timeout" : "network error";
    }
    if (asleepReason) {
      if (Date.now() >= deadline) throw new Error(APP_NOT_AWAKE_ERROR);
      if (!wakeAnnounced) {
        wakeAnnounced = true;
        opts.onProgress?.("Waiting for the app to wake up");
        lastStillWaitingAt = Date.now();
      } else if (Date.now() - lastStillWaitingAt >= 20_000) {
        lastStillWaitingAt = Date.now();
        opts.onProgress?.("Still waiting for the app to wake up");
      }
    }
    const wait = Math.min(retryDelayMs, Math.max(0, deadline - Date.now()));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (Date.now() >= deadline) throw new Error(APP_NOT_AWAKE_ERROR);
  }
}

const cookieRejectRe =
  /(reject optional|reject all|reject non|decline|only necessary|necessary only|essential only|use necessary|reject|refuse)/i;
const laterRe =
  /^(later|maybe later|remind me later|not now|do this later|skip for now|skip|continue later|verify later|later, thanks)$/i;
const gentleCloseRe = /^(close|dismiss|no thanks|no, thanks|×|x)$/i;

export interface PopupDismissResult {
  clicked: string[];
}

/**
 * Gently close cookie banners and email-verification modals before step 1.
 * Preference order: reject-optional buttons → "Later" buttons → close/dismiss.
 * Only visible controls are clicked. Returns the labels that were clicked.
 */
export async function dismissPopups(page: Page): Promise<PopupDismissResult> {
  const clicked: string[] = [];
  const buttons = page.locator('button, [role="button"], a, input[type="button"], input[type="submit"]');
  const triedTexts = new Set<string>();
  for (let round = 0; round < 6; round++) {
    let count = 0;
    try {
      count = Math.min(await buttons.count(), 250);
    } catch {
      break;
    }
    let clickedThisRound = false;
    for (let i = 0; i < count; i++) {
      const b = buttons.nth(i);
      let visible = false;
      try {
        visible = await b.isVisible();
      } catch {
        continue;
      }
      if (!visible) continue;
      let text = "";
      try {
        text = ((await b.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
        if (!text) text = ((await b.getAttribute("value").catch(() => null)) || "").trim();
        if (!text) text = ((await b.getAttribute("aria-label").catch(() => null)) || "").trim();
      } catch {
        continue;
      }
      if (!text || text.length > 80) continue;
      const matches = cookieRejectRe.test(text) || laterRe.test(text) || gentleCloseRe.test(text);
      if (!matches) continue;
      const key = text.toLowerCase();
      if (triedTexts.has(key)) continue;
      triedTexts.add(key);
      try {
        await b.click({ timeout: 1500 });
        clicked.push(text);
        clickedThisRound = true;
        await new Promise((r) => setTimeout(r, 350));
        break;
      } catch {
        // The control may be covered or detached; try the next candidate.
      }
    }
    if (!clickedThisRound) break;
  }
  return { clicked };
}

/** Result of the sign-in attempt. */
export type LoginResult = "submitted" | "already_signed_in" | "no_login_form";

/** Count visible controls among the first matches of a locator (max 40). */
async function visibleCount(page: Page, selector: string): Promise<number> {
  const items = page.locator(selector);
  let count = 0;
  try {
    const total = Math.min(await items.count(), 40);
    for (let i = 0; i < total; i++) {
      if (await items.nth(i).isVisible().catch(() => false)) count++;
    }
  } catch {
    return 0;
  }
  return count;
}

/**
 * Decide whether a page without a login form is an already signed-in app view.
 * Positive signs: a visible sign out / log out control, or real app content
 * (enough visible text and controls) on a page that does not look like an
 * auth screen. Auth screens (login URL, email/username field, password prompt
 * text) are never treated as signed in.
 */
const signOutRe = /^\s*(sign out|signout|sign out of|log out|logout|log off|sign off)\s*$/i;

export async function looksSignedIn(page: Page): Promise<boolean> {
  try {
    // Strong positive: a visible sign out / log out control.
    const clickable = page.locator('a, button, [role="button"], [role="link"]');
    const total = Math.min(await clickable.count(), 60);
    for (let i = 0; i < total; i++) {
      const el = clickable.nth(i);
      if (!(await el.isVisible().catch(() => false))) continue;
      const text = ((await el.innerText().catch(() => "")) || "").trim();
      const aria = ((await el.getAttribute("aria-label").catch(() => null)) || "").trim();
      if (signOutRe.test(text) || signOutRe.test(aria)) return true;
    }

    // Auth screens are not signed in.
    let path = "";
    try {
      path = new URL(page.url()).pathname.toLowerCase();
    } catch {
      path = "";
    }
    if (/(^|\/)(login|log-in|signin|sign-in|sign_in|auth|authenticate|sso|register|signup|sign-up|forgot-password|reset-password)(\/|$)/.test(path)) {
      return false;
    }
    const authFields = await visibleCount(
      page,
      'input[type="password"], input[type="email"], input[autocomplete="username"], input[name*="email" i], input[name*="username" i], input[placeholder*="email" i], input[placeholder*="username" i]'
    );
    if (authFields > 0) return false;
    const text = ((await page.locator("body").innerText({ timeout: 3_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
    const lower = text.toLowerCase();
    if (
      /(forgot password|reset password|create an account|create account|sign in to|log in to|enter your email|enter your username|continue with google|verification code|verify your email)/.test(
        lower
      )
    ) {
      return false;
    }

    // Real app content: enough visible text and more than one control.
    if (text.length < 200) return false;
    const controls = await visibleCount(page, 'a, button, [role="button"], input[type="submit"]');
    return controls >= 2;
  } catch {
    return false;
  }
}

/** How long to wait for a login form or a sign-in link to appear. */
export const LOGIN_WAIT_MS = 60_000;
/** Pause between checks while waiting for the login form. */
export const LOGIN_POLL_MS = 300;
/** Reload a still-blank page once after this long, inside the same wait budget. */
export const LOGIN_RELOAD_AFTER_MS = 20_000;
/** How long to wait for the password field after clicking the sign-in link. */
export const LOGIN_FORM_WAIT_MS = 15_000;

const signInLinkRe = /^(sign in|log in|login|sign on)$/i;

/** Paths that are login or auth screens, never the signed-in app. */
const loginPathRe = /(^|\/)(login|log-in|signin|sign-in|sign_in|auth|authenticate|sso)(\/|$)/;

/** True when the URL path is a login or auth path. */
export function isLoginPath(url: string): boolean {
  try {
    return loginPathRe.test(new URL(url).pathname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Login page for an app link: the app link's origin plus "/login".
 * Falls back to the app link as given when it is not a valid URL.
 */
export function loginUrlFor(appUrl: string): string {
  try {
    return `${new URL(appUrl).origin}/login`;
  } catch {
    return appUrl;
  }
}

export interface TryLoginOptions {
  /** Test hook: total time to wait for a login form or a sign-in link. */
  waitMs?: number;
  /** Test hook: pause between checks. */
  pollMs?: number;
  /** Test hook: reload a still-blank page once after this long. */
  reloadAfterMs?: number;
  /** Login page to open again after a sign-out fallback (origin + "/login"). */
  loginUrl?: string;
}

type Loc = ReturnType<Page["locator"]>;

/**
 * Run `check` again and again until it returns a value or the wait runs out.
 * Returns null when the wait runs out or the check throws.
 */
export async function waitFor<T>(
  check: () => Promise<T | null>,
  waitMs: number,
  pollMs: number
): Promise<T | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const value = await check().catch(() => null);
    if (value !== null && value !== undefined) return value;
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, left)));
  }
}

/** First visible password field, or null. */
async function findVisiblePassword(page: Page): Promise<Loc | null> {
  const inputs = page.locator('input[type="password"]');
  const total = Math.min(await inputs.count().catch(() => 0), 5);
  for (let i = 0; i < total; i++) {
    const input = inputs.nth(i);
    if (await input.isVisible().catch(() => false)) return input;
  }
  return null;
}

/** First visible sign-in link or button ("Sign in", "Log in", "Login", "Sign on"), or null. */
async function findVisibleSignInLink(page: Page): Promise<Loc | null> {
  const links = page
    .locator('a, button, [role="button"], [role="link"]')
    .filter({ hasText: signInLinkRe });
  const total = Math.min(await links.count().catch(() => 0), 20);
  for (let i = 0; i < total; i++) {
    const link = links.nth(i);
    if (await link.isVisible().catch(() => false)) return link;
  }
  return null;
}

/**
 * Short description of the current page for error messages: the URL and a few
 * visible button/link labels. Never includes field values or login details.
 */
export async function describeLoginPage(page: Page): Promise<string> {
  let url = "";
  try {
    url = page.url();
  } catch {
    url = "";
  }
  const labels: string[] = [];
  try {
    const controls = page.locator('a, button, [role="button"], [role="link"]');
    const total = Math.min(await controls.count().catch(() => 0), 80);
    for (let i = 0; i < total && labels.length < 8; i++) {
      const el = controls.nth(i);
      if (!(await el.isVisible().catch(() => false))) continue;
      const text = ((await el.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
      if (text && text.length <= 40 && !labels.includes(text)) labels.push(text);
    }
  } catch {
    /* labels are best effort */
  }
  const where = url || "unknown page";
  if (labels.length === 0) return where;
  return `${where} (visible buttons and links: ${labels.map((l) => `"${l}"`).join(", ")})`;
}

/** True when the page shows no visible content at all (or cannot be read yet). */
async function looksBlank(page: Page): Promise<boolean> {
  try {
    const controls = await visibleCount(page, 'a, button, [role="button"], [role="link"]');
    if (controls > 0) return false;
    const text = ((await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "")) || "").trim();
    return text.length === 0;
  } catch {
    return true;
  }
}

/** Reload the same page once after a stalled blank load. Errors are ignored. */
async function reloadLoginPage(page: Page): Promise<void> {
  try {
    if (typeof page.reload === "function") {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
    } else {
      await page.goto(page.url(), { waitUntil: "domcontentloaded", timeout: 30_000 });
    }
  } catch {
    /* keep waiting inside the same budget */
  }
}

/** First visible sign-out control ("Log out", "Sign out", ...), or null. */
async function findVisibleSignOutControl(page: Page): Promise<Loc | null> {
  const controls = page.locator('a, button, [role="button"], [role="link"]');
  const total = Math.min(await controls.count().catch(() => 0), 60);
  for (let i = 0; i < total; i++) {
    const el = controls.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const text = ((await el.innerText().catch(() => "")) || "").trim();
    const aria = ((await el.getAttribute("aria-label").catch(() => null)) || "").trim();
    if (signOutRe.test(text) || signOutRe.test(aria)) return el;
  }
  return null;
}

/** Clear cookies and local storage for the site (sign-out fallback). */
async function clearSiteSession(page: Page): Promise<void> {
  try {
    await page.context().clearCookies();
  } catch {
    /* ignore */
  }
  try {
    await page.evaluate(() => {
      try {
        localStorage.clear();
      } catch {
        /* ignore */
      }
      try {
        sessionStorage.clear();
      } catch {
        /* ignore */
      }
    });
  } catch {
    /* ignore */
  }
}

/**
 * Leave an active session before login: click the app's own sign-out control
 * and wait for the login page. When no control is found, or it does not lead
 * to the login page, clear cookies and local storage and open the login page.
 */
async function signOutToLogin(page: Page, loginUrl: string | undefined, pollMs: number): Promise<void> {
  const control = await findVisibleSignOutControl(page);
  if (control) {
    await control.click({ timeout: 5_000 }).catch(() => undefined);
    await page.waitForLoadState("domcontentloaded", { timeout: 8_000 }).catch(() => undefined);
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
    const form = await waitFor(
      async () => (await findVisiblePassword(page)) ?? (await findVisibleSignInLink(page)),
      LOGIN_FORM_WAIT_MS,
      pollMs
    );
    if (form) return;
  }
  await clearSiteSession(page);
  if (loginUrl) {
    await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
  } else {
    await reloadLoginPage(page);
  }
}

/**
 * Sign in to the target app when login details were supplied. A signed-in
 * session is signed out first. Waits for the page to settle: the login page
 * can render the form late, or a landing page with a "Log in" link can show
 * first. A cold host can stall the first load for a long time, so the wait is
 * 60 seconds and a still blank page is reloaded once after 20 seconds. Best
 * effort: looks for a visible email/username field, a password field, and a
 * submit button. When no login form appears before the wait runs out, returns
 * "already_signed_in" if the page looks like a signed-in app view, otherwise
 * "no_login_form".
 */
export async function tryLogin(
  page: Page,
  email: string,
  password: string,
  opts: TryLoginOptions = {}
): Promise<LoginResult> {
  const waitMs = opts.waitMs ?? LOGIN_WAIT_MS;
  const pollMs = opts.pollMs ?? LOGIN_POLL_MS;
  const reloadAfterMs = opts.reloadAfterMs ?? LOGIN_RELOAD_AFTER_MS;
  try {
    // 0. A signed-in session is signed out before the login form is filled.
    if (
      !(await findVisiblePassword(page)) &&
      !(await findVisibleSignInLink(page)) &&
      (await looksSignedIn(page))
    ) {
      await signOutToLogin(page, opts.loginUrl, pollMs);
    }

    // 1. Wait for either a visible password field or a visible sign-in link.
    type Screen = { kind: "password"; input: Loc } | { kind: "link"; link: Loc };
    const deadline = Date.now() + waitMs;
    let reloaded = false;
    let screen: Screen | null = null;
    for (;;) {
      const input = await findVisiblePassword(page);
      if (input) {
        screen = { kind: "password", input };
        break;
      }
      const link = await findVisibleSignInLink(page);
      if (link) {
        screen = { kind: "link", link };
        break;
      }
      const left = deadline - Date.now();
      if (left <= 0) break;
      // A stalled first load shows nothing. Reload once, then keep waiting.
      if (!reloaded && waitMs - left >= reloadAfterMs && (await looksBlank(page))) {
        reloaded = true;
        await reloadLoginPage(page);
        continue;
      }
      await new Promise((r) => setTimeout(r, Math.min(pollMs, left)));
    }

    // 2. Click the sign-in link, then wait for the login form to render.
    let passwordInput: Loc | null = null;
    if (screen?.kind === "link") {
      await screen.link.click({ timeout: 5_000 }).catch(() => undefined);
      await page.waitForLoadState("domcontentloaded", { timeout: 8_000 }).catch(() => undefined);
      passwordInput = await waitFor(
        () => findVisiblePassword(page),
        Math.min(waitMs, LOGIN_FORM_WAIT_MS),
        pollMs
      );
    } else if (screen?.kind === "password") {
      passwordInput = screen.input;
    }

    if (!passwordInput) {
      if (await looksSignedIn(page)) return "already_signed_in";
      console.warn(`[login] Could not find a login form on ${await describeLoginPage(page)}`);
      return "no_login_form";
    }
    const emailInput = page
      .locator(
        'input[type="email"], input[autocomplete="username"], input[name*="email" i], input[placeholder*="email" i], input[type="text"]'
      )
      .first();
    const hasEmail = (await emailInput.count()) > 0 && (await emailInput.isVisible().catch(() => false));
    if (hasEmail) {
      await emailInput.fill(email, { timeout: 5_000 });
    }
    await passwordInput.fill(password, { timeout: 5_000 });
    const submit = page
      .locator(
        'button[type="submit"], input[type="submit"], button:has-text("Sign in"), button:has-text("Log in"), button:has-text("Login"), button:has-text("Continue")'
      )
      .first();
    if ((await submit.count()) > 0) await submit.click({ timeout: 5_000 });
    else await passwordInput.press("Enter");
    await page.waitForLoadState("domcontentloaded", { timeout: 8_000 }).catch(() => undefined);
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1_500));
    return "submitted";
  } catch {
    if (await looksSignedIn(page).catch(() => false)) return "already_signed_in";
    console.warn(`[login] Login failed on ${await describeLoginPage(page).catch(() => "unknown page")}`);
    return "no_login_form";
  }
}

/** How long to wait for the app to leave the login page after sign-in. */
export const DASHBOARD_WAIT_MS = 30_000;

export interface WaitForSignedInPageOptions {
  /** Test hook: total time to wait for the app to leave the login page. */
  waitMs?: number;
  /** Test hook: pause between checks. */
  pollMs?: number;
}

/**
 * After the login form is submitted, wait until the login form is gone and
 * the app has moved off the login page. Returns true when the page is ready
 * for the dashboard snapshot, false when the wait runs out.
 */
export async function waitForSignedInPage(page: Page, opts: WaitForSignedInPageOptions = {}): Promise<boolean> {
  const waitMs = opts.waitMs ?? DASHBOARD_WAIT_MS;
  const pollMs = opts.pollMs ?? LOGIN_POLL_MS;
  const ready = await waitFor(async () => {
    if (await findVisiblePassword(page)) return null;
    if (isLoginPath(page.url())) return null;
    return true;
  }, waitMs, pollMs);
  return ready === true;
}
