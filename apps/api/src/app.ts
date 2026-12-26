import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { AppError, generateId } from "@fr4m3/contracts";
import type { Logger } from "@fr4m3/logger";

export interface ReadinessProbe {
  check(): Promise<Record<string, "ok" | "unavailable">>;
}

export interface ApiAppDependencies {
  logger: Logger;
  readiness: ReadinessProbe;
}

declare global {
  namespace Express {
    interface Request {
      traceId: string;
      log: Logger;
    }
  }
}

/**
 * Deep HTTP module for FR4M3 API.
 * Tests and production share this exact interface; external checks enter through ReadinessProbe.
 */
export function createApiApp(deps: ApiAppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  // Attach correlation traceId + scoped logger to every request.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incoming = req.header("x-trace-id");
    const traceId =
      incoming && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(incoming)
        ? incoming
        : generateId();
    req.traceId = traceId;
    req.log = deps.logger.child({ traceId, method: req.method, path: req.path });
    res.setHeader("x-trace-id", traceId);
    next();
  });

  // Liveness: process is up (never fails due to temporary downstream outage).
  app.get("/health/live", (_req: Request, res: Response) => {
    res.status(200).json({ status: "ok" });
  });

  // Readiness: required dependencies are reachable for this instance.
  app.get("/health/ready", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const checks = await deps.readiness.check();
      const healthy = Object.values(checks).every((status) => status === "ok");
      res.status(healthy ? 200 : 503).json({
        status: healthy ? "ok" : "degraded",
        checks,
        traceId: req.traceId,
      });
    } catch (err) {
      next(err);
    }
  });

  // Versioned API router (domain modules mount here in Milestones 1–4).
  const v1 = express.Router();
  v1.get("/", (req: Request, res: Response) => {
    res.status(200).json({
      service: "fr4m3-api",
      version: "v1",
      traceId: req.traceId,
    });
  });
  app.use("/api/v1", v1);

  // 404 handler in standard error envelope.
  app.use((req: Request, res: Response) => {
    const err = new AppError("VALIDATION_ERROR", `Route not found: ${req.method} ${req.path}`, {
      statusCode: 404,
    });
    res.status(err.statusCode).json(err.toEnvelope(req.traceId));
  });

  // Central error handler: never leaks stack traces or secrets.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      req.log.warn("request rejected", { errorCode: err.code, statusCode: err.statusCode });
      res.status(err.statusCode).json(err.toEnvelope(req.traceId));
      return;
    }

    req.log.error("unhandled error", { error: err });
    const internal = new AppError("INTERNAL_ERROR", "An unexpected error occurred.");
    res.status(internal.statusCode).json(internal.toEnvelope(req.traceId));
  });

  return app;
}
