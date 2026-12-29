/** API router — mounted under /api. */
import { Router } from "express";
import { demosRouter } from "./demos.js";
import { eventsRouter } from "./events-route.js";

export const apiRouter = Router();

apiRouter.use("/demos", demosRouter);
apiRouter.use("/demos/:id/events", eventsRouter);
