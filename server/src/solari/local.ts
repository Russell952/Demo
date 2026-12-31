/**
 * Test-only local Chromium driver. Runs a real headless Chromium from
 * patchright-core and injects rrweb's recorder so the run produces a genuine
 * rrweb NDJSON replay. Used only by the local end-to-end script; production
 * never takes this path (DEMO_LOCAL_BROWSER is ignored in production).
 */
import { readFileSync } from "fs";
import { createRequire } from "module";
import { dirname, join } from "path";
import { chromium } from "patchright-core";
import type { Page } from "patchright-core";
import type { DemoBrowserSession } from "./browser.js";

const require = createRequire(import.meta.url);

let rrwebSourceCache: string | null = null;
export function rrwebBundleSource(): string {
  if (!rrwebSourceCache) {
    let bundlePath: string;
    try {
      bundlePath = require.resolve("rrweb/dist/rrweb.umd.min.cjs");
    } catch {
      // Newer rrweb packages do not export the dist subpath; read the file directly.
      bundlePath = join(dirname(require.resolve("rrweb")), "rrweb.umd.min.cjs");
    }
    rrwebSourceCache = readFileSync(bundlePath, "utf-8");
  }
  return rrwebSourceCache;
}

const RECORDER_INIT = `
(() => {
  const KEY = "__rrweb_events_v1";
  const ACTIVE = "__rrweb_active_v1";
  const load = () => {
    try { const raw = sessionStorage.getItem(KEY); return raw ? JSON.parse(raw) : []; } catch (e) { return window.__rrwebEvents || []; }
  };
  const save = (events) => {
    window.__rrwebEvents = events;
    try { sessionStorage.setItem(KEY, JSON.stringify(events)); } catch (e) {}
  };
  if (!window.__rrwebEvents) window.__rrwebEvents = load();
  const start = () => {
    if (window.__rrwebStarted || !window.rrweb || typeof window.rrweb.record !== "function") return;
    window.__rrwebStarted = true;
    try {
      window.rrweb.record({
        emitEvent: (event) => {
          const events = window.__rrwebEvents || [];
          events.push(event);
          save(events);
        },
        recordCanvas: false,
        collectFonts: false,
        recordCrossOriginIframes: false,
      });
    } catch (e) { /* recorder failure must not fail the page */ }
  };
  const isActive = () => {
    try { return sessionStorage.getItem(ACTIVE) === "1"; } catch (e) { return false; }
  };
  // Start only after startRecording() marks the dashboard, and keep recording
  // across later navigations. Nothing before the dashboard is captured.
  window.__rrwebStart = () => {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
  };
  window.__rrwebBegin = () => {
    if (!isActive()) {
      window.__rrwebEvents = [];
      save(window.__rrwebEvents);
      try { sessionStorage.setItem(ACTIVE, "1"); } catch (e) {}
    }
    window.__rrwebStart();
  };
  if (isActive()) window.__rrwebStart();
})();
`;

export async function openLocalBrowserSession(recording: boolean): Promise<DemoBrowserSession> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Local browser driver is not available in production");
  }
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = (await context.newPage()) as unknown as Page;
  if (recording) {
    await page.addInitScript({ content: rrwebBundleSource() });
    await page.addInitScript({ content: RECORDER_INIT });
  }
  let closed = false;
  const closeOnce = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await browser.close().catch(() => undefined);
  };
  let recordingStarted = false;
  return {
    id: `local_${Date.now()}`,
    page,
    recording,
    async startRecording(): Promise<void> {
      if (!recording || recordingStarted) return;
      recordingStarted = true;
      await page.evaluate("window.__rrwebBegin && window.__rrwebBegin()").catch(() => undefined);
    },
    close: closeOnce,
    async closeAndGetReplay(): Promise<Uint8Array | null> {
      let ndjson = "";
      if (recording && !closed) {
        try {
          ndjson = await page.evaluate(
            `(() => { try { return sessionStorage.getItem("__rrweb_events_v1") || JSON.stringify(window.__rrwebEvents || []); } catch (e) { return JSON.stringify(window.__rrwebEvents || []); } })()`
          );
        } catch {
          ndjson = "";
        }
      }
      await closeOnce();
      if (!ndjson) return null;
      let events: unknown;
      try {
        events = JSON.parse(ndjson);
      } catch {
        return null;
      }
      if (!Array.isArray(events) || events.length === 0) return null;
      return new TextEncoder().encode(events.map((e) => JSON.stringify(e)).join("\n"));
    },
  };
}
