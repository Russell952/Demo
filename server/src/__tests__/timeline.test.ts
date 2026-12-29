import { describe, expect, it } from "vitest";
import type { DemoStep, VideoEdits } from "@demo/shared";
import { buildTimeline, parseReplayNdjson } from "../video/timeline.js";

const T0 = 1_700_000_000_000;

function step(id: string, label: string, action: DemoStep["action"], startMs: number, endMs: number): DemoStep {
  return {
    id,
    label,
    action,
    target: "#x",
    value: null,
    verify: null,
    ok: true,
    note: null,
    startedAt: new Date(T0 + startMs).toISOString(),
    endedAt: new Date(T0 + endMs).toISOString(),
  };
}

function ndjson(events: Array<Record<string, unknown>>): string {
  return events.map((e) => JSON.stringify(e)).join("\n");
}

const baseEvents = [
  { type: 4, timestamp: T0, data: { width: 1440, height: 900 } },
  { type: 2, timestamp: T0 + 10, data: {} },
  { type: 3, timestamp: T0 + 1000, data: { source: 2, type: 2, x: 300, y: 400 } },
  { type: 3, timestamp: T0 + 4000, data: { source: 2, type: 2, x: 600, y: 500 } },
  { type: 3, timestamp: T0 + 12000, data: { source: 0, type: 0 } },
];

const steps = [
  step("step_1", "Add a client", "click", 950, 1300),
  step("step_2", "Add a project", "click", 3950, 4400),
  step("step_3", "Show the board", "click", 7000, 7500),
];

function edits(partial: Partial<VideoEdits> = {}): VideoEdits {
  return { captions: {}, removedStepIds: [], trimStart: 0, trimEnd: null, ...partial };
}

describe("parseReplayNdjson", () => {
  it("parses events, meta size, and rrweb click events", () => {
    const info = parseReplayNdjson(ndjson(baseEvents));
    expect(info.events).toHaveLength(5);
    expect(info.durationMs).toBe(12_000);
    expect(info.recWidth).toBe(1440);
    expect(info.recHeight).toBe(900);
    expect(info.clicks).toEqual([
      { ms: 1000, x: 300, y: 400 },
      { ms: 4000, x: 600, y: 500 },
    ]);
  });

  it("skips malformed lines and rejects empty input", () => {
    const info = parseReplayNdjson(`not json\n${JSON.stringify(baseEvents[0])}\n{bad`);
    expect(info.events).toHaveLength(1);
    expect(() => parseReplayNdjson("")).toThrow();
  });
});

describe("buildTimeline", () => {
  const replay = parseReplayNdjson(ndjson(baseEvents));

  it("adds a title card, captions per step, and click highlights at 30 fps", () => {
    const tl = buildTimeline({ replay, steps, edits: edits() });
    expect(tl.fps).toBe(30);
    expect(tl.width).toBe(1920);
    expect(tl.height).toBe(1080);
    expect(tl.titleFrames).toBe(75);
    expect(tl.durationSec).toBeCloseTo(tl.totalFrames / 30, 6);
    expect(tl.frames[0].title).toBe(true);
    const replayFrames = tl.frames.filter((f) => !f.title);
    expect(replayFrames.every((f) => typeof f.recMs === "number")).toBe(true);
    const captions = Array.from(new Set(replayFrames.map((f) => f.caption).filter(Boolean)));
    expect(captions).toEqual(["Add a client", "Add a project", "Show the board"]);
    const withClick = replayFrames.find((f) => f.caption === "Add a client" && f.click);
    expect(withClick?.click).toEqual({ x: 300, y: 400 });
    // Window starts ~400ms before step 1 and ends ~1200ms after the last step.
    expect(replayFrames[0].recMs!).toBeGreaterThanOrEqual(500);
    expect(replayFrames[0].recMs!).toBeLessThanOrEqual(600);
    expect(replayFrames[replayFrames.length - 1].recMs!).toBeGreaterThanOrEqual(8500);
    expect(tl.speed).toBe(1);
  });

  it("uses edited captions", () => {
    const tl = buildTimeline({ replay, steps, edits: edits({ captions: { step_1: "Edited caption" } }) });
    expect(tl.frames.some((f) => f.caption === "Edited caption")).toBe(true);
    expect(tl.frames.some((f) => f.caption === "Add a client")).toBe(false);
  });

  it("removing a step cuts its time from the video", () => {
    const full = buildTimeline({ replay, steps, edits: edits() });
    const cut = buildTimeline({ replay, steps, edits: edits({ removedStepIds: ["step_2"] }) });
    expect(cut.keptMs).toBeLessThan(full.keptMs - 300);
    expect(cut.totalFrames).toBeLessThan(full.totalFrames);
    // No caption for the removed step, and no frames inside its window.
    expect(cut.frames.some((f) => f.caption === "Add a project")).toBe(false);
    expect(cut.frames.some((f) => f.recMs !== null && f.recMs > 4100 && f.recMs < 4300)).toBe(false);
  });

  it("trim start and end shorten the video", () => {
    const full = buildTimeline({ replay, steps, edits: edits() });
    const trimmed = buildTimeline({ replay, steps, edits: edits({ trimStart: 1, trimEnd: 1 }) });
    expect(trimmed.keptMs).toBeCloseTo(full.keptMs - 2000, -1);
    expect(trimmed.totalFrames).toBeLessThan(full.totalFrames);
  });

  it("throws when trim removes everything", () => {
    expect(() => buildTimeline({ replay, steps, edits: edits({ trimStart: 60 }) })).toThrow(/Trim/);
  });

  it("cuts everything before the dashboard marker", () => {
    // Dashboard at 3900ms: the login page and first step window (950-1300ms)
    // sit before the marker and must not appear in the video.
    const tl = buildTimeline({ replay, steps, edits: edits(), recordFromMs: 3900 });
    const replayFrames = tl.frames.filter((f) => !f.title);
    expect(replayFrames.length).toBeGreaterThan(0);
    expect(replayFrames.every((f) => (f.recMs as number) >= 3900)).toBe(true);
    // Captions from steps before the marker are not shown.
    expect(tl.frames.some((f) => f.caption === "Add a client")).toBe(false);
    expect(tl.frames.some((f) => f.caption === "Add a project")).toBe(true);
  });

  it("throws when the dashboard marker is after the whole run", () => {
    expect(() => buildTimeline({ replay, steps, edits: edits(), recordFromMs: 12_000 })).toThrow();
  });

  it("speeds up long replays to stay under the max length", () => {
    const longEvents = [
      { type: 4, timestamp: T0, data: { width: 1440, height: 900 } },
      { type: 3, timestamp: T0 + 300_000, data: { source: 0, type: 0 } },
    ];
    const longReplay = parseReplayNdjson(ndjson(longEvents));
    const longSteps = [step("step_1", "A", "click", 1000, 1500), step("step_2", "B", "click", 280_000, 281_000)];
    const tl = buildTimeline({ replay: longReplay, steps: longSteps, edits: edits(), maxSeconds: 140 });
    expect(tl.durationSec).toBeLessThanOrEqual(140.01);
    expect(tl.speed).toBeGreaterThan(2);
  });
});
