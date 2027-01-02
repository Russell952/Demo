import { describe, expect, it } from "vitest";
import type { Page } from "patchright-core";
import type { DemoStep } from "@demo/shared";
import {
  normalizeVisibleText,
  requireStepTarget,
  resolveTarget,
  verifyStep,
  waitForClickTargetOrSkip,
} from "../demo/runner.js";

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

  it("waits for a still-loading page instead of failing on the skip link", async () => {
    const startedAt = Date.now();
    const loadedText = "Projects\nNo projects yet";
    const page = {
      url: () => "https://app.rayern.com.ng/projects",
      waitForLoadState: async () => undefined,
      locator: () => ({
        innerText: async () => (Date.now() - startedAt < 60 ? "Skip to main content" : loadedText),
        count: async () => 0,
        first: () => ({ isVisible: async () => false }),
      }),
      evaluate: async (arg: unknown) => {
        if (typeof arg === "string") return undefined;
        return {
          url: "https://app.rayern.com.ng/projects",
          title: "Projects",
          text: Date.now() - startedAt < 60 ? "Skip to main content" : loadedText,
          elements: [],
        };
      },
    } as unknown as Page;
    const result = await verifyStep(page, makeStep({ verify: "No projects yet" }), before, { waitMs: 1_500 });
    expect(result.ok).toBe(true);
    expect(result.note).toContain("Verified");
  });
});

/** Fake page with visible controls and forgiving text/role lookup. */
function makeControlPage(opts: {
  controls?: Array<{ text: string; ariaLabel?: string }>;
  exactTextFound?: boolean;
  partialTextFound?: boolean;
  roleFound?: boolean;
  bodyText?: string;
}) {
  const makeLoc = (text: string, ariaLabel?: string, visible = true) => ({
    isVisible: async () => visible,
    innerText: async () => text,
    getAttribute: async (name: string) => (name === "aria-label" ? ariaLabel ?? null : null),
    click: async () => undefined,
  });
  const controls = (opts.controls ?? []).map((c) => makeLoc(c.text, c.ariaLabel));
  const list = (items: ReturnType<typeof makeLoc>[]) => ({
    count: async () => items.length,
    nth: (i: number) => items[i] ?? makeLoc("", undefined, false),
    first: () => items[0] ?? makeLoc("", undefined, false),
  });
  const empty = list([]);
  const page = {
    url: () => "https://app.rayern.com.ng/dashboard",
    waitForLoadState: async () => undefined,
    getByText: (arg: RegExp | string) => {
      if (arg instanceof RegExp) return opts.exactTextFound ? list([makeLoc("Exact match")]) : empty;
      return opts.partialTextFound ? list([makeLoc("Partial match")]) : empty;
    },
    getByRole: () => (opts.roleFound ? list([makeLoc("Role match")]) : empty),
    locator: (selector: string) => {
      if (selector === "body") return { innerText: async () => opts.bodyText ?? "Projects dashboard with plenty of real content" };
      if (selector.startsWith("a, button")) return list(controls);
      return empty;
    },
    evaluate: async () => null,
  };
  return page as unknown as Page;
}

describe("resolveTarget falls back when the exact text is missing", () => {
  it("uses a case-insensitive partial text match when the exact text is absent", async () => {
    const page = makeControlPage({ exactTextFound: false, partialTextFound: true });
    const found = await resolveTarget(page, 'text="Projects"');
    expect(found).not.toBeNull();
    expect(await found!.innerText()).toBe("Partial match");
  });

  it("uses role + name when no text matches", async () => {
    const page = makeControlPage({ exactTextFound: false, partialTextFound: false, roleFound: true });
    const found = await resolveTarget(page, 'text="View all"');
    expect(found).not.toBeNull();
    expect(await found!.innerText()).toBe("Role match");
  });

  it("uses the nearest visible link or button with that name as the last fallback", async () => {
    const page = makeControlPage({ controls: [{ text: "Clients and Projects" }] });
    const found = await resolveTarget(page, 'text="Projects"');
    expect(found).not.toBeNull();
    expect(await found!.innerText()).toBe("Clients and Projects");
  });
});

describe("waitForClickTargetOrSkip", () => {
  it("returns a soft skip note for a missing View all link instead of throwing", async () => {
    const page = makeControlPage({ bodyText: "Business overview\nSome app content is here" });
    const step = makeStep({ label: "View all projects", action: "click", target: 'text="View all"', value: null });
    const note = await waitForClickTargetOrSkip(page, step, 20);
    expect(note).toContain('Skipped: could not find "text="View all""');
    expect(note).toContain('The page shows "Business overview".');
  });

  it("returns null when the click target is present", async () => {
    const page = makeControlPage({ controls: [{ text: "Projects" }] });
    const step = makeStep({ label: "Open Projects", action: "click", target: 'text="Projects"', value: null });
    await expect(waitForClickTargetOrSkip(page, step, 20)).resolves.toBeNull();
  });
});
