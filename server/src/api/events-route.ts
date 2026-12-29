/**
 * SSE events route.
 * GET /api/demos/:id/events
 */
import { Router, type Request, type Response } from "express";
import { getDemo } from "../store/index.js";
import { subscribe } from "./events.js";
import { param } from "./helpers.js";
import { ownerIdOf } from "../security/auth.js";
import { tryAcquireSse, releaseSse } from "../security/rate-limit.js";

export const eventsRouter = Router({ mergeParams: true });

eventsRouter.get("/", (req: Request, res: Response) => {
  const id = param(req, "id");
  const demo = getDemo(id);
  if (!demo || demo.ownerId !== ownerIdOf(req)) {
    res.status(404).json({ error: "Demo not found" });
    return;
  }
  if (!tryAcquireSse(id)) {
    res.status(429).json({ error: "Too many event connections" });
    return;
  }
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  res.write(
    `data: ${JSON.stringify({
      type: "connected",
      demoId: id,
      data: { status: demo.status },
      timestamp: new Date().toISOString(),
    })}\n\n`
  );
  subscribe(id, res);

  const heartbeat = setInterval(() => {
    res.write(": heartbeat\n\n");
  }, 15_000);

  req.on("close", () => {
    clearInterval(heartbeat);
    releaseSse(id);
  });
});
