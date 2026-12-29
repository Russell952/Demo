/**
 * Browser session adapter.
 *
 * Opens a real Solari cloud browser (recording opt-in at session create),
 * hands back its default Playwright-compatible page, and after close polls
 * `downloadReplay` because the rrweb upload is asynchronous after release.
 *
 * A test-only local Chromium driver (with an injected rrweb recorder) can be
 * enabled in development with DEMO_LOCAL_BROWSER=1. It is never available in
 * production and is used to prove the pipeline without a Solari key.
 */
import type { Page } from "patchright-core";
import type { BrowserSession } from "@solarisdk/browser";
import { getBrowserSolari } from "./client.js";
import { config } from "../config/index.js";
import { openLocalBrowserSession } from "./local.js";

export interface DemoBrowserSession {
  id: string;
  page: Page;
  recording: boolean;
  /**
   * Start capturing the rrweb replay at the current page (the dashboard).
   * Solari has no mid-session recording switch, so its session records from
   * launch and the pipeline cuts everything before the dashboard marker.
   * The local test driver starts its recorder here for real.
   */
  startRecording(): Promise<void>;
  /** Close the browser and release the session without waiting for a replay. */
  close(): Promise<void>;
  /** Close the browser and return the rrweb NDJSON replay (null if absent). */
  closeAndGetReplay(): Promise<Uint8Array | null>;
}

const LAUNCH_TIMEOUT_MS = 60_000;
const REPLAY_POLL_ATTEMPTS = 12; // × 2s = up to ~24s after close
const REPLAY_POLL_DELAY_MS = 2_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function getDefaultPage(session: BrowserSession): Promise<Page> {
  const contexts = session.contexts();
  if (contexts.length > 0 && contexts[0].pages().length > 0) {
    return contexts[0].pages()[0] as unknown as Page;
  }
  return (await session.newPage()) as unknown as Page;
}

/**
 * Poll for the replay after the session is released. Solari documents a
 * ~1-3s finalization window; a 404 before upload is normal, so keep polling.
 */
export async function downloadReplayWithPoll(sessionId: string): Promise<Uint8Array | null> {
  const solari = getBrowserSolari();
  for (let attempt = 1; attempt <= REPLAY_POLL_ATTEMPTS; attempt++) {
    await new Promise((r) => setTimeout(r, REPLAY_POLL_DELAY_MS));
    try {
      const blob = await solari.sessions.downloadReplay(sessionId);
      if (blob && blob.byteLength > 0) return blob;
    } catch (err) {
      const status = (err as { status?: number }).status;
      // 404/410 = not uploaded yet (or recording was off). Keep polling.
      if (status !== 404 && status !== 410 && attempt % 4 === 0) {
        console.warn(
          `[replay] poll ${attempt} failed for session ${sessionId.slice(0, 10)}…: ${
            err instanceof Error ? err.message.slice(0, 120) : String(err)
          }`
        );
      }
    }
  }
  return null;
}

async function openSolariSession(recording: boolean): Promise<DemoBrowserSession> {
  const solari = getBrowserSolari();
  const session = await withTimeout(
    solari.launch({ recording, retries: 1, probe: true, probeTimeoutMs: 5_000 }),
    LAUNCH_TIMEOUT_MS,
    "Solari browser launch"
  );
  const page = await getDefaultPage(session);
  let closed = false;
  const closeOnce = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await withTimeout(session.close(), 15_000, "Solari browser close").catch(() => undefined);
  };
  return {
    id: session.id,
    page,
    recording,
    async startRecording(): Promise<void> {
      // Solari records from session launch; the dashboard timestamp set by the
      // runner marks where the video starts.
    },
    close: closeOnce,
    async closeAndGetReplay(): Promise<Uint8Array | null> {
      await closeOnce();
      if (!recording) return null;
      return downloadReplayWithPoll(session.id);
    },
  };
}

export async function openBrowser(opts: { recording?: boolean; local?: boolean } = {}): Promise<DemoBrowserSession> {
  const recording = opts.recording !== false;
  const useLocal = opts.local === true || config.localBrowser;
  if (useLocal) {
    return openLocalBrowserSession(recording);
  }
  return openSolariSession(recording);
}
