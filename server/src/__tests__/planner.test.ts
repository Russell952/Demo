import { describe, expect, it } from "vitest";
import { parseJsonLoose, validatePlanSteps } from "../ai/planner.js";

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

const dashboardSnapshot = {
  url: "https://app.rayern.com.ng/dashboard",
  title: "Dashboard",
  text: "Business overview\nEverything your client pipeline needs, connected in one calm workspace.\nQuick Actions\nReview Deliverables",
  elements: [
    { selector: "#quick-actions", tag: "button", text: "Quick Actions" },
    { selector: "#review-deliverables", tag: "a", text: "Review Deliverables" },
    { selector: "#client-name", tag: "input", text: "" },
    { selector: "#add-client", tag: "button", text: "Add client" },
    { selector: "#project-name", tag: "input", text: "" },
    { selector: "#project-client", tag: "select", text: "" },
    { selector: "#show-board", tag: "button", text: "Show board" },
  ],
};

const rayernSnapshot = {
  url: "https://app.rayern.com.ng/dashboard",
  title: "Dashboard",
  text: "Business overview\nSkip to main content",
  elements: [
    { selector: 'a[href="/clients"]', tag: "a", text: "Clients", href: "/clients" },
    { selector: 'a[href="/projects"]', tag: "a", text: "Projects", href: "/projects" },
    { selector: 'a[href="/tasks"]', tag: "a", text: "Tasks", href: "/tasks" },
  ],
};

describe("planner targets come from the observed page", () => {
  it("maps a text target to the observed sidebar selector and drops an invented View all link", () => {
    const raw = [
      { label: "Open Clients", action: "click", target: 'a[href="/clients"]', value: "", verify: "" },
      { label: "Open Projects", action: "click", target: 'text="Projects"', value: "", verify: "" },
      { label: "Open Tasks", action: "click", target: 'a[href="/tasks"]', value: "", verify: "" },
      { label: "Wait", action: "wait", target: "page", value: "1000", verify: "" },
      { label: "Scroll", action: "scroll", target: "page", value: "300", verify: "" },
      {
        label: "View all projects",
        action: "click",
        target: 'text="View all"',
        value: "",
        verify: "0 No projects yet",
      },
    ];
    const steps = validatePlanSteps({ steps: raw }, rayernSnapshot);
    expect(steps).toHaveLength(5);
    expect(steps.some((s) => /view all/i.test(s.target) || /view all/i.test(s.label))).toBe(false);
    const projectsStep = steps.find((s) => s.label === "Open Projects");
    expect(projectsStep?.target).toBe('a[href="/projects"]');
    const observed = new Set(rayernSnapshot.elements.map((e) => e.selector));
    for (const step of steps) {
      if (step.target === "page") continue;
      expect(observed.has(step.target)).toBe(true);
    }
  });

  it("does not keep an invented empty-state verify string", () => {
    const raw = [
      { label: "Open Clients", action: "click", target: 'a[href="/clients"]', value: "", verify: "0 No projects yet" },
      { label: "Open Projects", action: "click", target: 'a[href="/projects"]', value: "", verify: "" },
      { label: "Open Tasks", action: "click", target: 'a[href="/tasks"]', value: "", verify: "" },
      { label: "Wait", action: "wait", target: "page", value: "1000", verify: "" },
      { label: "Scroll", action: "scroll", target: "page", value: "300", verify: "" },
    ];
    const steps = validatePlanSteps({ steps: raw }, rayernSnapshot);
    expect(steps[0].verify).toBeNull();
  });
});

describe("validatePlanSteps verify check against the snapshot", () => {
  it("repairs verify text that is not quoted exactly or not present in the snapshot", () => {
    const raw = fiveSteps();
    raw[1].verify = "quick   ACTIONS";
    raw[2].verify = "actions quick";
    raw[3].verify = "#review-deliverables";
    raw[4].verify = "Clients and projects listed";
    const steps = validatePlanSteps({ steps: raw }, dashboardSnapshot);
    expect(steps[1].verify).toBe("Quick Actions");
    expect(steps[2].verify).toBe("Quick Actions");
    expect(steps[3].verify).toBe("selector:#review-deliverables");
    // The model invented this phrase; the snapshot has it nowhere.
    expect(steps[4].verify).toBeNull();
    expect(steps.some((s) => s.verify?.includes("Clients and projects listed"))).toBe(false);
  });

  it("keeps exact snapshot verify text and drops a raw selector that is not in the snapshot", () => {
    const raw = fiveSteps();
    raw[0].verify = "Business overview";
    raw[1].verify = "selector:#quick-actions";
    raw[2].verify = "selector:#made-up";
    raw[3].verify = "Review Deliverables";
    const steps = validatePlanSteps({ steps: raw }, dashboardSnapshot);
    expect(steps[0].verify).toBe("Business overview");
    expect(steps[1].verify).toBe("selector:#quick-actions");
    expect(steps[2].verify).toBeNull();
    expect(steps[3].verify).toBe("Review Deliverables");
  });
});

describe("validatePlanSteps removes login steps", () => {
  function loginSteps() {
    return [
      { label: "Enter email address", action: "type", target: "#email", value: "demo@rayern.com", verify: "" },
      { label: "Enter password", action: "type", target: "#password", value: "secret-pass", verify: "" },
      { label: "Sign in to workspace", action: "click", target: 'text="Signing in..."', value: "", verify: "" },
    ];
  }

  it("removes login steps and keeps the valid dashboard steps", () => {
    const steps = validatePlanSteps({ steps: [...loginSteps(), ...fiveSteps()] });
    expect(steps).toHaveLength(5);
    expect(steps.some((s) => s.target === "#email" || s.target === "#password")).toBe(false);
    expect(steps.some((s) => /signing in/i.test(s.target))).toBe(false);
    expect(steps[0].target).toBe("#client-name");
  });

  it("removes a plain Log in click and an email field with a type selector", () => {
    const raw = [
      { label: "Enter email", action: "type", target: 'input[type="email"]', value: "demo@rayern.com", verify: "" },
      { label: "Continue", action: "click", target: 'text="Log in"', value: "", verify: "" },
      ...fiveSteps(),
    ];
    const steps = validatePlanSteps({ steps: raw });
    expect(steps).toHaveLength(5);
    expect(steps.some((s) => /log in/i.test(s.target))).toBe(false);
  });

  it("fails with a clear message when only login steps remain", () => {
    expect(() => validatePlanSteps({ steps: loginSteps() })).toThrow(/only login steps/);
  });

  it("fails with a clear message when too few steps remain after removing login steps", () => {
    expect(() => validatePlanSteps({ steps: [...loginSteps(), ...fiveSteps().slice(0, 3)] })).toThrow(
      /3 login step\(s\), which were removed. Only 3 valid steps remain; expected 5 to 10/
    );
  });
});

describe("parseJsonLoose", () => {
  it("reads the first object when the model returns two JSON blocks", () => {
    const first = { steps: fiveSteps() };
    const second = { steps: fiveSteps().slice(0, 2) };
    const text = `${JSON.stringify(first)}\n${JSON.stringify(second)}`;
    expect(parseJsonLoose(text)).toEqual(first);
  });

  it("ignores trailing text after the JSON object", () => {
    const first = { steps: fiveSteps() };
    const text = `${JSON.stringify(first)}\n\nThese steps should reach the goal.`;
    expect(parseJsonLoose(text)).toEqual(first);
  });

  it("reads a fenced JSON block followed by prose", () => {
    const first = { steps: fiveSteps() };
    const text = `Here is the plan:\n\n\`\`\`json\n${JSON.stringify(first)}\n\`\`\`\n\nLet me know if you want changes.`;
    expect(parseJsonLoose(text)).toEqual(first);
  });

  it("keeps braces inside strings and escapes", () => {
    const first = { steps: fiveSteps(), note: 'a } b { \\" }' };
    const text = `${JSON.stringify(first)}\n{"steps":[]}`;
    expect(parseJsonLoose(text)).toEqual(first);
  });

  it("throws a clear error when there is no valid JSON object", () => {
    expect(() => parseJsonLoose("no json here")).toThrow(/not valid JSON/);
    expect(() => parseJsonLoose('{"steps": [broken')).toThrow(/not valid JSON/);
  });
});
