import { describe, expect, it } from "vitest";
import type { Page } from "patchright-core";
import type { DemoStep } from "@demo/shared";
import { normalizeVisibleText, requireStepTarget, verifyStep } from "../demo/runner.js";

const before = { url: "https://app.rayern.com.ng/dashboard", text: "", scrollY: 0, dialogs: 0 };

function makeStep(patch: Partial<DemoStep> = {}): DemoStep {
  return {
    id: "step_1",
    label: "Scroll down",
    action: "scroll",
    target: "page",
    value: "400",
    verify: null,
    ok: null,
    note: null,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

/** Minimal fake page: body text from `text`, fresh snapshot text from `snapshotText`. */
function makePage(state: { text: string; snapshotText?: string }) {
  let snapshotCalls = 0;
  let pendingSnapshot = false;
  const page = {
    url: () => "https://app.rayern.com.ng/dashboard",
    locator: () => ({
      innerText: async () => state.text,
      count: async () => 0,
      first: () => ({ isVisible: async () => false }),
    }),
    evaluate: async (arg: unknown) => {
      if (typeof arg === "string") {
        pendingSnapshot = true;
        return undefined;
      }
      if (pendingSnapshot) {
        pendingSnapshot = false;
        snapshotCalls++;
        return {
          url: "https://app.rayern.com.ng/dashboard",
          title: "Dashboard",
          text: state.snapshotText ?? state.text,
          elements: [],
        };
      }
      return 0;
    },
  };
  return { page: page as unknown as Page, snapshotCalls: () => snapshotCalls };
}

describe("requireStepTarget", () => {
  it("fails quickly with the page text when the selector is not on the page", async () => {
    const pageText = "Business overview\nEverything your client pipeline needs, connected in one calm workspace.";
    const page = {
      url: () => "https://app.rayern.com.ng/dashboard",
      evaluate: async (arg: unknown) => {
        if (typeof arg === "string") return undefined;
        return { url: "https://app.rayern.com.ng/dashboard", title: "Dashboard", text: pageText, elements: [] };
      },
      locator: () => ({
        innerText: async () => pageText,
        count: async () => 0,
        first: () => ({ waitFor: async () => Promise.reject(new Error("Timeout 4000ms exceeded")) }),
      }),
    } as unknown as Page;
    const step = makeStep({ label: "Enter email address", action: "type", target: "#email", value: "demo@rayern.com" });
    const started = Date.now();
    await expect(requireStepTarget(page, step, 20)).rejects.toThrow(
      'Step "Enter email address" could not find "#email" on the page. The page shows "Business overview".'
    );
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("does not check targets for page wait and scroll steps", async () => {
    const page = {
      locator: () => {
        throw new Error("should not be called");
      },
    } as unknown as Page;
    await expect(requireStepTarget(page, makeStep({ action: "wait", target: "page" }), 20)).resolves.toBeUndefined();
    await expect(requireStepTarget(page, makeStep({ action: "scroll", target: "page" }), 20)).resolves.toBeUndefined();
  });
});

describe("verifyStep text check", () => {
  it("compares case-insensitively and ignores extra whitespace", async () => {
    const { page } = makePage({ text: "Business overview\nQuick   Actions\nReview Deliverables" });
    expect(normalizeVisibleText("  Quick\t\tActions ")).toBe("quick actions");
    const result = await verifyStep(page, makeStep({ verify: "QUICK ACTIONS" }), before, { waitMs: 0 });
    expect(result.ok).toBe(true);
    expect(result.note).toBe('Verified: "QUICK ACTIONS" is visible on the page');
  });

  it("takes a fresh snapshot and checks once more when the text is missing at first", async () => {
    const { page, snapshotCalls } = makePage({
      text: "Business overview",
      snapshotText: "Business overview\nClients and Projects",
    });
    const result = await verifyStep(page, makeStep({ verify: "clients and projects" }), before, { waitMs: 0 });
    expect(result.ok).toBe(true);
    expect(snapshotCalls()).toBeGreaterThan(0);
  });

  it("fails with the real page heading when the text is still missing", async () => {
    const pageText =
      "Business overview\nEverything your client pipeline needs, connected in one calm workspace.\nQuick Actions\nReview Deliverables";
    const { page, snapshotCalls } = makePage({ text: pageText, snapshotText: pageText });
    const result = await verifyStep(
      page,
      makeStep({ verify: "Clients and projects listed" }),
      before,
      { waitMs: 0 }
    );
    expect(result.ok).toBe(false);
    expect(snapshotCalls()).toBeGreaterThan(0);
    expect(result.note).toContain('Expected text "Clients and projects listed" did not appear on the page.');
    expect(result.note).toContain('The page shows "Business overview".');
  });

  it("checks a selector verify by visibility of that element", async () => {
    const { page } = makePage({ text: "Quick Actions" });
    const result = await verifyStep(page, makeStep({ verify: "selector:#quick-actions" }), before, { waitMs: 0 });
    expect(result.ok).toBe(false);
    expect(result.note).toContain('Expected element "#quick-actions" did not appear on the page.');
    expect(result.note).toContain("Quick Actions");
  });
});
