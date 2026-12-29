import { describe, expect, it } from "vitest";
import {
  assertStatusTransition,
  InvalidTransitionError,
  isValidStatusTransition,
  VALID_STATUS_TRANSITIONS,
} from "../states";
import {
  DEMO_STATUSES,
  emptyVideoInfo,
  normalizeVideoEdits,
  stepActionLabel,
  validateEditableSteps,
} from "../types";

describe("demo status transitions", () => {
  it("allows the happy path and blocks double approval", () => {
    expect(isValidStatusTransition("queued", "planning")).toBe(true);
    expect(isValidStatusTransition("planning", "awaiting_approval")).toBe(true);
    expect(isValidStatusTransition("awaiting_approval", "running")).toBe(true);
    expect(isValidStatusTransition("running", "rendering")).toBe(true);
    expect(isValidStatusTransition("rendering", "done")).toBe(true);
    expect(isValidStatusTransition("awaiting_approval", "running")).toBe(true);
    // Approving twice (running → running) is not allowed.
    expect(isValidStatusTransition("running", "running")).toBe(false);
    expect(isValidStatusTransition("done", "running")).toBe(false);
    // Re-render after done is allowed without a browser run.
    expect(isValidStatusTransition("done", "rendering")).toBe(true);
    expect(isValidStatusTransition("rendering", "done")).toBe(true);
  });

  it("has an entry for every status", () => {
    for (const status of DEMO_STATUSES) {
      expect(Array.isArray(VALID_STATUS_TRANSITIONS[status])).toBe(true);
    }
  });

  it("throws InvalidTransitionError with from/to", () => {
    try {
      assertStatusTransition("running", "awaiting_approval");
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(InvalidTransitionError);
      expect((err as InvalidTransitionError).message).toContain("running → awaiting_approval");
    }
  });
});

describe("video edits validation", () => {
  it("normalizes a full edits object", () => {
    const edits = normalizeVideoEdits({
      captions: { step_1: "Add a client" },
      removedStepIds: ["step_2", "step_2"],
      trimStart: 1.5,
      trimEnd: 2,
    });
    expect(edits).toEqual({
      captions: { step_1: "Add a client" },
      removedStepIds: ["step_2"],
      trimStart: 1.5,
      trimEnd: 2,
    });
  });

  it("defaults missing fields", () => {
    expect(normalizeVideoEdits({})).toEqual({ captions: {}, removedStepIds: [], trimStart: 0, trimEnd: null });
    expect(emptyVideoInfo().edits).toEqual({ captions: {}, removedStepIds: [], trimStart: 0, trimEnd: null });
  });

  it("rejects bad edits", () => {
    expect(() => normalizeVideoEdits(null)).toThrow();
    expect(() => normalizeVideoEdits({ trimStart: -1 })).toThrow();
    expect(() => normalizeVideoEdits({ trimEnd: -2 })).toThrow();
    expect(() => normalizeVideoEdits({ captions: { a: 5 } })).toThrow();
    expect(() => normalizeVideoEdits({ removedStepIds: [1] })).toThrow();
  });
});

describe("editable steps validation", () => {
  const base = { id: "step_1", label: "Add client", action: "click", target: "#add", value: null, verify: null };

  it("accepts a valid step list and drops deleted steps", () => {
    const out = validateEditableSteps([
      base,
      { id: "step_2", label: "Type name", action: "type", target: "#name", value: "Acme", verify: "Acme" },
    ]);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ action: "type", value: "Acme", verify: "Acme" });
  });

  it("rejects empty lists, bad actions, and empty labels", () => {
    expect(() => validateEditableSteps([])).toThrow();
    expect(() => validateEditableSteps([{ ...base, action: "navigate" }])).toThrow();
    expect(() => validateEditableSteps([{ ...base, label: "  " }])).toThrow();
    expect(() => validateEditableSteps([base, { ...base, id: "step_1" }])).toThrow();
  });

  it("labels actions for the UI", () => {
    expect(stepActionLabel("click")).toBe("Click");
    expect(stepActionLabel("select")).toBe("Select");
  });
});
