// ── Demo ───────────────────────────────────────────────────────────────────

export type DemoStatus =
  | "queued"
  | "planning"
  | "awaiting_approval"
  | "running"
  | "rendering"
  | "done"
  | "failed";

export const DEMO_STATUSES: DemoStatus[] = [
  "queued",
  "planning",
  "awaiting_approval",
  "running",
  "rendering",
  "done",
  "failed",
];

export type StepAction = "click" | "type" | "select" | "wait" | "scroll";

export const STEP_ACTIONS: StepAction[] = ["click", "type", "select", "wait", "scroll"];

export interface DemoStep {
  id: string;
  /** Caption text for the video. Also shown in the step list. */
  label: string;
  action: StepAction;
  /** CSS selector, Playwright text selector, or "page" for wait/scroll. */
  target: string;
  /** Text for type, option for select, milliseconds for wait, pixels for scroll. */
  value: string | null;
  /** Optional visible text the page should show after this step. */
  verify: string | null;
  ok: boolean | null;
  /** Verification detail recorded by the runner. */
  note: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface VideoEdits {
  /** Step id → caption text. Missing entries use the step label. */
  captions: Record<string, string>;
  /** Steps cut from the video. */
  removedStepIds: string[];
  /** Seconds trimmed from the start of the run window. */
  trimStart: number;
  /** Seconds trimmed from the end of the run window. Null = no end trim. */
  trimEnd: number | null;
}

export interface VideoInfo {
  /** Object key of the rendered MP4 in the artifact store. */
  key: string | null;
  /** Duration of the last render in seconds. */
  duration: number | null;
  edits: VideoEdits;
  /** Object key of the saved rrweb NDJSON replay used for re-renders. */
  replayKey: string | null;
  /** Replay length in milliseconds. */
  replayDurationMs: number | null;
  /**
   * Replay-relative offset in ms where the dashboard starts. Frames before
   * this point (login page, cookie banner, email verification) are cut from
   * the video.
   */
  recordFromMs: number | null;
  updatedAt: string | null;
}

export interface Demo {
  id: string;
  ownerId?: string;
  url: string;
  goal: string;
  status: DemoStatus;
  /** Close cookie banners and email-verification modals before step 1. */
  dismissPopups: boolean;
  steps: DemoStep[];
  video: VideoInfo;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDemoInput {
  url: string;
  /** Target-app login entered by the user at run time. Never stored. */
  loginEmail: string;
  loginPassword: string;
}

/** Fixed planning goal — the form only asks for the link and login. */
export const DEFAULT_DEMO_GOAL =
  "Show the app's core flow: the dashboard, clients and projects, and other main screens.";

export const DEFAULT_VIDEO_EDITS: VideoEdits = {
  captions: {},
  removedStepIds: [],
  trimStart: 0,
  trimEnd: null,
};

export function emptyVideoInfo(): VideoInfo {
  return {
    key: null,
    duration: null,
    edits: { ...DEFAULT_VIDEO_EDITS, captions: {}, removedStepIds: [] },
    replayKey: null,
    replayDurationMs: null,
    recordFromMs: null,
    updatedAt: null,
  };
}

/** Validate and normalize edits coming from the API or Mongo. Throws on bad input. */
export function normalizeVideoEdits(input: unknown): VideoEdits {
  if (input === null || typeof input !== "object") {
    throw new Error("edits must be an object");
  }
  const raw = input as Record<string, unknown>;
  const captions: Record<string, string> = {};
  if (raw.captions !== undefined && raw.captions !== null) {
    if (typeof raw.captions !== "object" || Array.isArray(raw.captions)) {
      throw new Error("edits.captions must be an object");
    }
    for (const [id, text] of Object.entries(raw.captions as Record<string, unknown>)) {
      if (typeof text !== "string") throw new Error("caption text must be a string");
      if (text.length > 200) throw new Error("caption text is too long (max 200)");
      captions[id] = text;
    }
  }
  let removedStepIds: string[] = [];
  if (raw.removedStepIds !== undefined && raw.removedStepIds !== null) {
    if (!Array.isArray(raw.removedStepIds) || raw.removedStepIds.some((x) => typeof x !== "string")) {
      throw new Error("edits.removedStepIds must be an array of step ids");
    }
    removedStepIds = Array.from(new Set(raw.removedStepIds as string[]));
  }
  const trimStart = raw.trimStart === undefined || raw.trimStart === null ? 0 : Number(raw.trimStart);
  const trimEnd = raw.trimEnd === undefined || raw.trimEnd === null ? null : Number(raw.trimEnd);
  if (!Number.isFinite(trimStart) || trimStart < 0) throw new Error("edits.trimStart must be a number >= 0");
  if (trimEnd !== null && (!Number.isFinite(trimEnd) || trimEnd < 0)) {
    throw new Error("edits.trimEnd must be a number >= 0 or null");
  }
  return { captions, removedStepIds, trimStart, trimEnd };
}

const ACTION_SET = new Set<string>(STEP_ACTIONS);

/** Shape accepted for editing steps before approval. */
export interface EditableStep {
  id: string;
  label: string;
  action: StepAction;
  target: string;
  value: string | null;
  verify: string | null;
}

/** Validate a step edit payload. Labels, deletion, and action fields are allowed. */
export function validateEditableSteps(input: unknown): EditableStep[] {
  if (!Array.isArray(input)) throw new Error("steps must be an array");
  if (input.length === 0) throw new Error("Keep at least one step");
  if (input.length > 20) throw new Error("Too many steps (max 20)");
  const out: EditableStep[] = [];
  const seen = new Set<string>();
  for (const [i, item] of input.entries()) {
    if (item === null || typeof item !== "object") throw new Error(`steps[${i}] must be an object`);
    const s = item as Record<string, unknown>;
    const id = typeof s.id === "string" && s.id ? s.id : `step_${i + 1}`;
    if (seen.has(id)) throw new Error(`duplicate step id: ${id}`);
    seen.add(id);
    const label = typeof s.label === "string" ? s.label.trim() : "";
    if (!label) throw new Error(`steps[${i}].label is required`);
    if (label.length > 200) throw new Error(`steps[${i}].label is too long (max 200)`);
    const action = typeof s.action === "string" ? s.action : "";
    if (!ACTION_SET.has(action)) throw new Error(`steps[${i}].action is invalid`);
    const target = typeof s.target === "string" ? s.target.trim() : "";
    if (!target) throw new Error(`steps[${i}].target is required`);
    const value = s.value === undefined || s.value === null || s.value === "" ? null : String(s.value);
    const verify = s.verify === undefined || s.verify === null || s.verify === "" ? null : String(s.verify);
    out.push({ id, label, action: action as StepAction, target, value, verify });
  }
  return out;
}

export function stepActionLabel(action: StepAction): string {
  switch (action) {
    case "click":
      return "Click";
    case "type":
      return "Type";
    case "select":
      return "Select";
    case "wait":
      return "Wait";
    case "scroll":
      return "Scroll";
  }
}
