import { describe, expect, it } from "vitest";
import { validatePlanSteps } from "../ai/planner.js";

function fiveSteps() {
  return [
    { label: "Type client name", action: "type", target: "#client-name", value: "Acme Ltd", verify: "" },
    { label: "Add client", action: "click", target: "#add-client", value: "", verify: "Acme Ltd" },
    { label: "Type project", action: "type", target: "#project-name", value: "Website", verify: "" },
    { label: "Pick client", action: "select", target: "#project-client", value: "Acme Ltd", verify: "" },
    { label: "Show board", action: "click", target: '#show-board', value: "", verify: "Board" },
  ];
}

describe("validatePlanSteps", () => {
  it("accepts 5 to 10 valid steps and normalizes values", () => {
    const steps = validatePlanSteps({ steps: fiveSteps() });
    expect(steps).toHaveLength(5);
    expect(steps[0]).toMatchObject({ action: "type", value: "Acme Ltd", verify: null });
    expect(steps[1]).toMatchObject({ action: "click", value: null, verify: "Acme Ltd" });
  });

  it("rejects fewer than 5 or more than 10 steps", () => {
    expect(() => validatePlanSteps({ steps: fiveSteps().slice(0, 4) })).toThrow(/5 to 10/);
    const many = Array.from({ length: 11 }, () => fiveSteps()[1]);
    expect(() => validatePlanSteps({ steps: many })).toThrow(/5 to 10/);
  });

  it("rejects bad actions and missing values for type/select", () => {
    const badAction = fiveSteps();
    (badAction[0] as Record<string, unknown>).action = "navigate";
    expect(() => validatePlanSteps({ steps: badAction })).toThrow(/action/);

    const noValue = fiveSteps();
    (noValue[0] as Record<string, unknown>).value = "";
    expect(() => validatePlanSteps({ steps: noValue })).toThrow(/non-empty value/);
  });

  it("defaults wait/scroll targets and clamps wait milliseconds", () => {
    const raw = fiveSteps();
    raw[3] = { label: "Wait for list", action: "wait", target: "", value: "999999", verify: "" } as never;
    raw[4] = { label: "Scroll down", action: "scroll", target: "", value: "400", verify: "" } as never;
    const steps = validatePlanSteps({ steps: raw });
    expect(steps[3]).toMatchObject({ action: "wait", target: "page", value: "10000" });
    expect(steps[4]).toMatchObject({ action: "scroll", target: "page", value: "400" });
  });

  it("rejects non-object output", () => {
    expect(() => validatePlanSteps(null)).toThrow();
    expect(() => validatePlanSteps({})).toThrow();
  });
});
