/**
 * Replay timeline: turns rrweb NDJSON + step timestamps + video edits into a
 * deterministic list of output frames (30 fps, landscape 1920x1080) with
 * captions, click highlights, a title card, trimmed ends, and cut steps.
 *
 * Time model:
 *  - Replay-relative ms = rrweb event timestamp - first event timestamp.
 *  - Step windows come from the recorded startedAt/endedAt (ISO strings).
 *  - The "run window" starts slightly before step 1 and ends shortly after the
 *    last step. trimStart/trimEnd (seconds) trim that window. Removed steps
 *    cut their own time intervals. The remaining spans play at slightly
 *    increased speed only when needed to stay under MAX_VIDEO_SECONDS.
 */
import type { DemoStep, VideoEdits } from "@demo/shared";

export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;
export const TITLE_SECONDS = 2.5;
export const MAX_VIDEO_SECONDS = 140;

export interface RrwebEvent {
  type: number;
  timestamp: number;
  data?: Record<string, unknown>;
}

export interface ReplayInfo {
  events: RrwebEvent[];
  firstTimestamp: number;
  durationMs: number;
  recWidth: number;
  recHeight: number;
  clicks: Array<{ ms: number; x: number; y: number }>;
}

export function parseReplayNdjson(input: string | Uint8Array | Buffer): ReplayInfo {
  const text = typeof input === "string" ? input : Buffer.from(input).toString("utf-8");
  const events: RrwebEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const evt = JSON.parse(trimmed) as RrwebEvent;
      if (evt && typeof evt === "object" && typeof evt.timestamp === "number" && typeof evt.type === "number") {
        events.push(evt);
      }
    } catch {
      // Skip malformed lines; a single bad line must not break the replay.
    }
  }
  if (events.length === 0) throw new Error("Replay is empty or not valid rrweb NDJSON");
  events.sort((a, b) => a.timestamp - b.timestamp);
  const firstTimestamp = events[0].timestamp;
  const durationMs = Math.max(0, events[events.length - 1].timestamp - firstTimestamp);

  let recWidth = 1440;
  let recHeight = 900;
  for (const e of events) {
    if (e.type === 4 && e.data) {
      const w = Number(e.data.width);
      const h = Number(e.data.height);
      if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
        recWidth = w;
        recHeight = h;
        break;
      }
    }
  }

  // rrweb IncrementalSnapshot (3) with source 2 (MouseInteraction) and type 2 (Click).
  const clicks: Array<{ ms: number; x: number; y: number }> = [];
  for (const e of events) {
    if (e.type !== 3 || !e.data) continue;
    if (Number(e.data.source) !== 2) continue;
    if (Number(e.data.type) !== 2) continue;
    const x = Number(e.data.x);
    const y = Number(e.data.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      clicks.push({ ms: Math.max(0, e.timestamp - firstTimestamp), x, y });
    }
  }
  clicks.sort((a, b) => a.ms - b.ms);
  return { events, firstTimestamp, durationMs, recWidth, recHeight, clicks };
}

export interface TimelineFrame {
  recMs: number | null;
  title: boolean;
  caption: string | null;
  stepNumber: number | null;
  click: { x: number; y: number } | null;
}

export interface Timeline {
  frames: TimelineFrame[];
  titleFrames: number;
  fps: number;
  width: number;
  height: number;
  recWidth: number;
  recHeight: number;
  durationSec: number;
  totalFrames: number;
  /** Trimmed/cut span of recording time that was kept, in replay-relative ms. */
  keptMs: number;
  /** Playback speed factor applied to keep the video under the limit. */
  speed: number;
}

export interface BuildTimelineInput {
  replay: ReplayInfo;
  steps: DemoStep[];
  edits: VideoEdits;
  /** Replay-relative ms where the dashboard starts. Earlier frames are cut. */
  recordFromMs?: number | null;
  fps?: number;
  maxSeconds?: number;
  titleSeconds?: number;
}

interface Interval {
  start: number;
  end: number;
}

function subtractIntervals(base: Interval, cuts: Interval[]): Interval[] {
  let spans: Interval[] = [base];
  for (const cut of cuts) {
    const next: Interval[] = [];
    for (const span of spans) {
      if (cut.end <= span.start || cut.start >= span.end) {
        next.push(span);
        continue;
      }
      if (cut.start > span.start) next.push({ start: span.start, end: cut.start });
      if (cut.end < span.end) next.push({ start: cut.end, end: span.end });
    }
    spans = next;
  }
  return spans.filter((s) => s.end - s.start > 1);
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals.slice().sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else out.push({ ...iv });
  }
  return out;
}

export function buildTimeline(input: BuildTimelineInput): Timeline {
  const { replay, steps, edits } = input;
  const fps = input.fps ?? VIDEO_FPS;
  const maxSeconds = input.maxSeconds ?? MAX_VIDEO_SECONDS;
  const titleSeconds = input.titleSeconds ?? TITLE_SECONDS;
  const titleFrames = Math.round(titleSeconds * fps);
  const replayDurationMs = replay.durationMs;

  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

  // Step windows in replay-relative ms.
  const stepWindows = steps
    .filter((s) => !!s.startedAt)
    .map((s) => {
      const startAbs = Date.parse(s.startedAt as string);
      const endAbs = s.endedAt ? Date.parse(s.endedAt) : startAbs + 1200;
      if (!Number.isFinite(startAbs)) return null;
      const start = clamp(startAbs - replay.firstTimestamp, 0, replayDurationMs);
      const end = clamp((Number.isFinite(endAbs) ? endAbs : startAbs + 1200) - replay.firstTimestamp, start + 120, replayDurationMs);
      return { step: s, start, end: Math.max(end, Math.min(replayDurationMs, start + 120)) };
    })
    .filter((w): w is { step: DemoStep; start: number; end: number } => w !== null)
    .sort((a, b) => a.start - b.start);

  // Run window: from just before step 1 to shortly after the last step.
  let runStart = 0;
  let runEnd = replayDurationMs;
  if (stepWindows.length > 0) {
    runStart = Math.max(0, stepWindows[0].start - 400);
    runEnd = Math.min(replayDurationMs, stepWindows[stepWindows.length - 1].end + 1200);
  }
  if (runEnd - runStart < 400) runEnd = Math.min(replayDurationMs, runStart + 400);

  // The dashboard marker: never show anything before it (login, cookie
  // banner, email verification).
  const dashboardMs = clamp(input.recordFromMs ?? 0, 0, replayDurationMs);

  // Trim start/end (seconds from the run window).
  const trimStartMs = Math.max(0, edits.trimStart * 1000);
  const trimEndMs = edits.trimEnd === null ? 0 : Math.max(0, edits.trimEnd * 1000);
  const start = clamp(Math.max(runStart + trimStartMs, dashboardMs), 0, replayDurationMs);
  const end = clamp(runEnd - trimEndMs, 0, replayDurationMs);
  if (end - start < 300) {
    throw new Error("Trim start/end or the dashboard start leaves no video to render");
  }

  // Cut removed step intervals.
  const removedSet = new Set(edits.removedStepIds);
  const removedIntervals = mergeIntervals(
    stepWindows
      .filter((w) => removedSet.has(w.step.id))
      .map((w) => ({ start: clamp(w.start, start, end), end: clamp(w.end, start, end) }))
      .filter((iv) => iv.end > iv.start)
  );
  const kept = subtractIntervals({ start, end }, removedIntervals);
  const keptMs = kept.reduce((sum, iv) => sum + (iv.end - iv.start), 0);
  if (keptMs < 200) throw new Error("Removing steps leaves no video to render");

  // Speed up only if needed to stay under the max length.
  const maxReplaySec = Math.max(1, maxSeconds - titleSeconds);
  const speed = Math.max(1, keptMs / 1000 / maxReplaySec);
  const replayFrames = Math.max(1, Math.ceil(((keptMs / speed) / 1000) * fps));

  // Map each output replay frame to a recording timestamp.
  const frameRecMs: number[] = [];
  let spanIdx = 0;
  let cumBefore = 0;
  for (let j = 0; j < replayFrames; j++) {
    const outMs = (j / fps) * 1000 * speed;
    while (spanIdx < kept.length - 1 && outMs >= cumBefore + (kept[spanIdx].end - kept[spanIdx].start)) {
      cumBefore += kept[spanIdx].end - kept[spanIdx].start;
      spanIdx++;
    }
    const span = kept[spanIdx];
    const recMs = Math.min(span.end, span.start + Math.max(0, outMs - cumBefore));
    frameRecMs.push(recMs);
  }

  const captionFor = (s: DemoStep): string => {
    const edited = edits.captions[s.id];
    if (typeof edited === "string" && edited.trim().length > 0) return edited.trim().slice(0, 200);
    return s.label;
  };

  // Clamp intervals for lookup to the kept range.
  const clipIntervals = (ivs: Interval[]) => ivs.map((iv) => ({ start: iv.start, end: iv.end }));

  const captions = stepWindows
    .filter((w) => !removedSet.has(w.step.id) && w.end > dashboardMs)
    .map((w) => {
      const index = stepWindows.indexOf(w);
      const nextStart = index + 1 < stepWindows.length ? stepWindows[index + 1].start : null;
      const until = nextStart !== null ? Math.max(w.end, nextStart) : Math.min(replayDurationMs, w.end + 800);
      return {
        start: Math.max(w.start, dashboardMs),
        end: until,
        text: captionFor(w.step),
        stepNumber: steps.findIndex((s) => s.id === w.step.id) + 1,
        action: w.step.action,
        stepStart: w.start,
      };
    });

  const clickFallbacks = stepWindows
    .filter((w) => w.step.action === "click" || w.step.action === "type" || w.step.action === "select")
    .map((w) => ({ start: w.start, end: Math.min(w.end, w.start + 900) }));

  const clicks = clipIntervals(replay.clicks.map((c) => ({ start: c.ms, end: c.ms }))).map((_, i) => replay.clicks[i]);

  const frames: TimelineFrame[] = [];
  for (let i = 0; i < titleFrames; i++) {
    frames.push({ recMs: null, title: true, caption: null, stepNumber: null, click: null });
  }
  for (let j = 0; j < replayFrames; j++) {
    const recMs = frameRecMs[j];
    let caption: string | null = null;
    let stepNumber: number | null = null;
    for (const c of captions) {
      if (recMs >= c.start && recMs <= c.end) {
        caption = c.text;
        stepNumber = c.stepNumber;
      }
    }
    // Soft click highlight: latest rrweb click within 750ms before the frame.
    let click: { x: number; y: number } | null = null;
    for (let k = clicks.length - 1; k >= 0; k--) {
      const c = clicks[k];
      if (c.ms > recMs + 100) continue;
      if (c.ms >= recMs - 750 && c.ms <= recMs + 100) {
        click = { x: c.x, y: c.y };
        break;
      }
      if (c.ms < recMs - 750) break;
    }
    if (!click) {
      for (const f of clickFallbacks) {
        if (recMs >= f.start && recMs <= f.end) {
          click = { x: replay.recWidth / 2, y: replay.recHeight / 2 };
          break;
        }
      }
    }
    frames.push({ recMs, title: false, caption, stepNumber, click });
  }

  return {
    frames,
    titleFrames,
    fps,
    width: VIDEO_WIDTH,
    height: VIDEO_HEIGHT,
    recWidth: replay.recWidth,
    recHeight: replay.recHeight,
    durationSec: frames.length / fps,
    totalFrames: frames.length,
    keptMs,
    speed,
  };
}
