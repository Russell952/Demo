/**
 * Demo routes (/api/demos).
 *
 *   GET    /                    list the caller's demos
 *   POST   /                    create a demo (starts planning)
 *   GET    /:id                 one demo
 *   PATCH  /:id/steps           edit labels / delete steps before approval
 *   POST   /:id/approve         approve step list once → run
 *   PATCH  /:id                 save video edits JSON
 *   POST   /:id/render          re-render from the saved replay + edits
 *   DELETE /:id                 delete a demo, its video and its replay
 *   GET    /:id/video           download/preview the MP4
 */
import { Router, type Request, type Response } from "express";
import { DEFAULT_DEMO_GOAL, validateEditableSteps, type Demo, type DemoStep } from "@demo/shared";
import { requireSameOrigin } from "../auth/session.js";
import { createDemoLimiter, runDemoLimiter, tryAcquireSlot } from "../security/rate-limit.js";
import { ownerIdOf } from "../security/auth.js";
import { safeUrlError, validateApplicationUrl, UrlValidationError } from "../security/url-validation.js";
import { config } from "../config/index.js";
import { createDemo, deleteDemo, getDemo, listDemosForOwner, updateDemo } from "../store/index.js";
import {
  approveDemo,
  beginRerender,
  clearLoginCredentials,
  hasLoginCredentials,
  saveEdits,
  setLoginCredentials,
  startPlanning,
} from "../pipeline/index.js";
import { getArtifactStore } from "../artifact/index.js";

export const demosRouter = Router();

function publicDemo(demo: Demo): Demo & { loginInMemory: boolean } {
  return { ...demo, loginInMemory: hasLoginCredentials(demo.id) };
}

function ownedDemo(req: Request, res: Response): Demo | null {
  const id = req.params.id;
  const demo = getDemo(typeof id === "string" ? id : "");
  if (!demo || demo.ownerId !== ownerIdOf(req)) {
    res.status(404).json({ error: "Demo not found" });
    return null;
  }
  return demo;
}

demosRouter.get("/", (req: Request, res: Response) => {
  res.json(listDemosForOwner(ownerIdOf(req)).map(publicDemo));
});

demosRouter.post("/", createDemoLimiter, requireSameOrigin, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  let parsedUrl: URL;
  try {
    parsedUrl = validateApplicationUrl(typeof body.url === "string" ? body.url : "");
  } catch (err) {
    if (err instanceof UrlValidationError) {
      res.status(400).json({ error: safeUrlError(err) });
      return;
    }
    throw err;
  }
  const loginEmail = typeof body.loginEmail === "string" ? body.loginEmail.trim() : "";
  const loginPassword = typeof body.loginPassword === "string" ? body.loginPassword : "";
  if (!loginEmail || !loginPassword) {
    res.status(400).json({ error: "Enter the login email and password for the app" });
    return;
  }
  if (loginEmail.length > 254 || loginPassword.length > 300) {
    res.status(400).json({ error: "Login details are too long" });
    return;
  }
  const goal = DEFAULT_DEMO_GOAL;
  const dismissPopups = true;

  if (!tryAcquireSlot()) {
    res.status(429).json({ error: "Too many demos are running. Try again in a moment." });
    return;
  }
  const demo = createDemo({
    url: parsedUrl.toString(),
    goal,
    dismissPopups,
    ownerId: ownerIdOf(req),
  });
  // In-memory only. Never persisted, never returned, never logged.
  setLoginCredentials(demo.id, { email: loginEmail, password: loginPassword });

  // Planning runs in the background. The slot is released there.
  void startPlanning(demo.id, { slotAcquired: true });
  res.status(201).json(publicDemo(demo));
});

demosRouter.get("/:id", (req: Request, res: Response) => {
  const demo = ownedDemo(req, res);
  if (!demo) return;
  res.json(publicDemo(demo));
});

demosRouter.patch("/:id/steps", requireSameOrigin, (req: Request, res: Response) => {
  const demo = ownedDemo(req, res);
  if (!demo) return;
  if (demo.status !== "awaiting_approval") {
    res.status(409).json({ error: "Steps can only be edited while awaiting approval" });
    return;
  }
  let editable;
  try {
    editable = validateEditableSteps((req.body as { steps?: unknown })?.steps);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Invalid steps" });
    return;
  }
  const existingById = new Map(demo.steps.map((s) => [s.id, s]));
  const steps: DemoStep[] = editable.map((e) => {
    const prev = existingById.get(e.id);
    return {
      id: e.id,
      label: e.label,
      action: e.action,
      target: e.target,
      value: e.value,
      verify: e.verify,
      ok: null,
      note: null,
      startedAt: null,
      endedAt: null,
      ...(prev ? {} : {}),
    };
  });
  const updated = updateDemo(demo.id, { steps });
  res.json(publicDemo(updated));
});

demosRouter.post("/:id/approve", runDemoLimiter, requireSameOrigin, (req: Request, res: Response) => {
  const demo = ownedDemo(req, res);
  if (!demo) return;
  const result = approveDemo(demo.id);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(publicDemo(getDemo(demo.id)!));
});

demosRouter.patch("/:id", requireSameOrigin, (req: Request, res: Response) => {
  const demo = ownedDemo(req, res);
  if (!demo) return;
  const body = (req.body ?? {}) as { edits?: unknown };
  if (body.edits === undefined) {
    res.status(400).json({ error: "edits is required" });
    return;
  }
  const result = saveEdits(demo.id, body.edits);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(publicDemo(getDemo(demo.id)!));
});

demosRouter.post("/:id/render", runDemoLimiter, requireSameOrigin, (req: Request, res: Response) => {
  const demo = ownedDemo(req, res);
  if (!demo) return;
  const result = beginRerender(demo.id);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(publicDemo(getDemo(demo.id)!));
});

demosRouter.delete("/:id", requireSameOrigin, async (req: Request, res: Response) => {
  const demo = ownedDemo(req, res);
  if (!demo) return;
  if (demo.status === "planning" || demo.status === "running" || demo.status === "rendering") {
    res.status(409).json({ error: "This demo is still in progress. Wait for it to finish, then delete it." });
    return;
  }
  const keys = [demo.video.key, demo.video.replayKey].filter((k): k is string => !!k);
  try {
    const store = getArtifactStore();
    for (const key of keys) await store.remove(key);
  } catch (err) {
    console.error("[api] delete artifacts failed:", err instanceof Error ? err.message : err);
    res.status(503).json({ error: "Could not delete this demo right now. Try again." });
    return;
  }
  deleteDemo(demo.id);
  clearLoginCredentials(demo.id);
  res.json({ ok: true });
});

demosRouter.get("/:id/video", async (req: Request, res: Response) => {
  const demo = ownedDemo(req, res);
  if (!demo) return;
  if (!demo.video.key) {
    res.status(404).json({ error: "No video has been rendered yet" });
    return;
  }
  try {
    const bytes = await getArtifactStore().read(demo.video.key);
    if (!bytes) {
      res.status(404).json({ error: "Video file not found" });
      return;
    }
    const download = req.query.download === "1";
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", String(bytes.length));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="demo-${demo.id}.mp4"`
    );
    res.end(bytes);
  } catch (err) {
    console.error("[api] video read failed:", err instanceof Error ? err.message : err);
    res.status(503).json({ error: "Video storage is not available right now" });
  }
});
