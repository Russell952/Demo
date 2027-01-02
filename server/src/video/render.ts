/**
 * Render an rrweb NDJSON replay to an MP4:
 *  1. Build a deterministic timeline (captions, clicks, title card, trims, cuts).
 *  2. Play the replay in a headless Chromium (rrweb Replayer), seek per frame,
 *     screenshot 1920x1080 JPEG frames.
 *  3. Pipe frames to ffmpeg (libx264, 30 fps, yuv420p, faststart).
 */
import { spawn } from "child_process";
import { once } from "events";
import { existsSync } from "fs";
import { mkdir } from "fs/promises";
import { dirname, isAbsolute } from "path";
import { chromium } from "patchright-core";
import type { DemoStep, VideoEdits } from "@demo/shared";
import { config } from "../config/index.js";
import { PLAYER_HTML } from "./player.js";
import { rrwebBundleSource } from "../solari/local.js";
import { buildTimeline, parseReplayNdjson } from "./timeline.js";

export interface RenderInput {
  replayNdjson: string | Uint8Array | Buffer;
  steps: DemoStep[];
  edits: VideoEdits;
  /** Replay-relative ms where the dashboard starts (frames before are cut). */
  recordFromMs?: number | null;
  title: string;
  subtitle?: string;
  url?: string;
  outputPath: string;
  onProgress?: (fraction: number) => void;
}

export interface RenderResult {
  durationSec: number;
  frames: number;
  width: number;
  height: number;
  fps: number;
  bytes: number;
  speed: number;
}

export async function renderReplayToMp4(input: RenderInput): Promise<RenderResult> {
  const replay = parseReplayNdjson(input.replayNdjson);
  const timeline = buildTimeline({
    replay,
    steps: input.steps,
    edits: input.edits,
    recordFromMs: input.recordFromMs ?? null,
  });

  await mkdir(dirname(input.outputPath), { recursive: true });

  const ffmpegPath = config.ffmpegPath;
  if (isAbsolute(ffmpegPath) && !existsSync(ffmpegPath)) {
    throw new Error(
      `Video render failed: ffmpeg binary is missing at ${ffmpegPath}. Run "npm run browser:install" or set FFMPEG_PATH.`
    );
  }

  const ff = spawn(
    ffmpegPath,
    [
      "-y",
      "-f", "image2pipe",
      "-framerate", String(timeline.fps),
      "-i", "-",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "23",
      "-pix_fmt", "yuv420p",
      "-r", String(timeline.fps),
      "-movflags", "+faststart",
      input.outputPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] }
  );
  let ffStderr = "";
  ff.stderr.on("data", (d: Buffer) => {
    if (ffStderr.length < 4000) ffStderr += d.toString();
  });
  const ffExit = new Promise<number>((resolve, reject) => {
    ff.on("error", (err) =>
      reject(
        new Error(`Video render failed: ffmpeg binary is missing or could not start (${ffmpegPath}): ${err.message}`)
      )
    );
    ff.on("close", (code) => resolve(code ?? -1));
  });

  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: timeline.width, height: timeline.height } });
    await page.setContent(PLAYER_HTML, { waitUntil: "load" });
    await page.addScriptTag({ content: rrwebBundleSource() });
    await page.evaluate(
      (args: { events: unknown; timeline: unknown; title: unknown }) => {
        return (window as unknown as { __initPlayer: (e: unknown, t: unknown, ti: unknown) => boolean }).__initPlayer(
          args.events,
          args.timeline,
          args.title
        );
      },
      {
        events: replay.events,
        timeline: {
          recWidth: timeline.recWidth,
          recHeight: timeline.recHeight,
          fps: timeline.fps,
          recWidthPx: timeline.width,
        },
        title: {
          title: input.title,
          subtitle: input.subtitle ?? "",
          url: input.url ?? "",
        },
      }
    );
    // Let the first full snapshot render.
    await page.waitForTimeout(400);

    const frameFn = async (frame: unknown) =>
      page.evaluate(
        (f: unknown) =>
          (window as unknown as { __frame: (frame: unknown) => Promise<void> }).__frame(f),
        frame
      );
    const shoot = async () => page.screenshot({ type: "jpeg", quality: 80 });
    const writeFrame = async (buf: Buffer) => {
      if (!ff.stdin.write(buf)) await once(ff.stdin, "drain");
    };

    // Title card: static, so screenshot once and repeat the same frame.
    if (timeline.titleFrames > 0) {
      await frameFn(timeline.frames[0]);
      const titleShot = await shoot();
      for (let i = 0; i < timeline.titleFrames; i++) await writeFrame(titleShot);
    }

    for (let i = timeline.titleFrames; i < timeline.totalFrames; i++) {
      await frameFn(timeline.frames[i]);
      const shot = await shoot();
      await writeFrame(shot);
      if (i % 30 === 0) input.onProgress?.(i / timeline.totalFrames);
    }
    input.onProgress?.(1);
  } finally {
    await browser.close().catch(() => undefined);
  }

  ff.stdin.end();
  const code = await ffExit;
  if (code !== 0) {
    throw new Error(`ffmpeg exited with code ${code}: ${ffStderr.slice(-600)}`);
  }
  const { stat } = await import("fs/promises");
  const info = await stat(input.outputPath);
  if (info.size < 1000) throw new Error("ffmpeg produced an empty video");
  return {
    durationSec: timeline.durationSec,
    frames: timeline.totalFrames,
    width: timeline.width,
    height: timeline.height,
    fps: timeline.fps,
    bytes: info.size,
    speed: timeline.speed,
  };
}
