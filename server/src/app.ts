/**
 * Express app construction.
 * Middleware order: helmet → cors → health → json parser → auth → rate limit
 * → routes → 404 → errors.
 */
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { config, isProduction } from "./config/index.js";
import { apiRouter } from "./api/index.js";
import { authRouter } from "./auth/routes.js";
import { sessionUserExists, sessionUserExistsCached } from "./auth/users.js";
import { requireAuth, setSessionUserChecker } from "./security/auth.js";
import { generalLimiter } from "./security/rate-limit.js";
import { safeUrlError } from "./security/url-validation.js";

export function buildApp(): express.Express {
  const app = express();
  app.set("trust proxy", config.trustProxy);
  app.disable("x-powered-by");

  app.use(
    helmet({
      frameguard: { action: "deny" },
      noSniff: true,
      referrerPolicy: { policy: "no-referrer" },
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", "data:"],
          mediaSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: "same-site" },
    })
  );

  const allowedOrigins = config.corsOrigin
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        return callback(null, false);
      },
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      credentials: true,
      maxAge: 600,
    })
  );

  const healthHandler = (_req: express.Request, res: express.Response) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  };
  app.get("/health", healthHandler);
  app.get("/api/health", healthHandler);

  setSessionUserChecker(sessionUserExists, sessionUserExistsCached);

  app.use(express.json({ limit: config.bodyLimit }));
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err && typeof err === "object" && "type" in err && (err as { type?: string }).type === "entity.parse.failed") {
        res.status(400).json({ error: "Malformed JSON body" });
        return;
      }
      if (
        err &&
        typeof err === "object" &&
        "type" in err &&
        ((err as { type?: string }).type === "entity.too.large" ||
          (err as { statusCode?: number }).statusCode === 413)
      ) {
        res.status(413).json({ error: "Request body too large" });
        return;
      }
      next(err);
    }
  );

  app.use("/api/auth", authRouter);
  app.use("/api", requireAuth);
  app.use("/api", generalLimiter);
  app.use("/api", apiRouter);
  app.use("/api", (_req: express.Request, res: express.Response) => {
    res.status(404).json({ error: "Not found" });
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err && typeof err === "object" && "name" in err && (err as { name?: string }).name === "UrlValidationError") {
      res.status(400).json({ error: safeUrlError(err) });
      return;
    }
    if (err && typeof err === "object" && (err as { statusCode?: number }).statusCode === 429) {
      res.status(429).json({ error: "Too many requests" });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[error] ${req.method} ${req.path}: ${message}`);
    if (!isProduction && err instanceof Error && err.stack) console.error(err.stack);
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}
