import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import { ZodError } from "zod";
import { AppError, generateId } from "@fr4m3/contracts";
import type { Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import { createAdminModule } from "./modules/admin/index.js";
import { createAuthModule, type AuthModule, type AuthUser } from "./modules/auth/index.js";
import {
  createNotificationsModule,
  type NotificationChannel,
  type NotificationsModule,
} from "./modules/notifications/index.js";
import { createProcessingModule } from "./modules/processing/index.js";
import { createUploadsModule } from "./modules/uploads/index.js";
import { createVideosModule } from "./modules/videos/index.js";
import { createTokenBucketRateLimiter, type RateLimiter } from "./shared/rate-limiter.js";
import type { MediaStorageProvider } from "./shared/storage/index.js";

export interface ReadinessProbe {
  check(): Promise<Record<string, "ok" | "unavailable">>;
}

export interface ApiAppDependencies {
  logger: Logger;
  readiness: ReadinessProbe;
  db?: Database;
  rateLimiter?: RateLimiter;
  storage?: MediaStorageProvider;
  notifications?: {
    channels: readonly NotificationChannel[];
    webhookSecret?: string;
    maxAttempts?: number;
  };
  uploads?: {
    maxUploadSizeBytes: number;
    partSizeBytes: number;
    uploadExpiryHours: number;
    presignTtlSeconds: number;
    admissionCapMbPerHour?: number;
    now?: () => Date;
  };
  auth?: {
    accessSecret: string;
    accessTokenTtlSeconds: number;
    refreshTokenTtlSeconds: number;
    cookieSecure: boolean;
    allowedOrigins: readonly string[];
    passwordHasherOptions?: {
      memoryCost?: number;
      timeCost?: number;
      parallelism?: number;
    };
    rateLimits?: {
      loginPerWindow?: number;
      registerPerWindow?: number;
      refreshPerWindow?: number;
      windowSeconds?: number;
    };
    now?: () => Date;
  };
}

declare module "fastify" {
  interface FastifyRequest {
    traceId: string;
    appLog: Logger;
    user?: AuthUser;
  }
}

export interface ApiAppHandle {
  app: FastifyInstance;
  auth?: AuthModule;
  notifications?: NotificationsModule;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Deep HTTP module for FR4M3 API (Fastify 5).
 * Tests and production share this exact interface; external checks enter through ReadinessProbe.
 */
export async function createApiApp(deps: ApiAppDependencies): Promise<ApiAppHandle> {
  const app = Fastify({
    logger: false,
    bodyLimit: 1024 * 1024, // 1 MiB — media uploads never pass through the API.
    trustProxy: true,
  });

  const allowedOrigins = deps.auth?.allowedOrigins ?? [];

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  await app.register(cors, {
    credentials: true,
    origin: allowedOrigins.length > 0 ? [...allowedOrigins] : false,
  });

  await app.register(cookie);

  // Register handlers BEFORE child plugins so encapsulated scopes inherit them.
  app.setNotFoundHandler(async (request, reply) => {
    const err = new AppError("VALIDATION_ERROR", `Route not found: ${request.method} ${request.url}`, {
      statusCode: 404,
    });
    return reply.status(err.statusCode).send(err.toEnvelope(request.traceId));
  });

  // Central error handler: maps AppError, ZodError, Fastify client errors without leaking secrets/stacks.
  app.setErrorHandler(async (error: unknown, request, reply) => {
    const traceId = request.traceId ?? generateId();
    const log = request.appLog ?? deps.logger.child({ traceId });

    if (error instanceof AppError) {
      log.warn("request rejected", { errorCode: error.code, statusCode: error.statusCode });
      return reply.status(error.statusCode).send(error.toEnvelope(traceId));
    }

    if (error instanceof ZodError) {
      const issues = error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      }));
      const validationErr = new AppError("VALIDATION_ERROR", "Request validation failed.", {
        details: { issues },
      });
      log.warn("validation failed", { errorCode: validationErr.code, issueCount: issues.length });
      return reply.status(validationErr.statusCode).send(validationErr.toEnvelope(traceId));
    }

    // Fastify native client errors (malformed JSON, body too large, unsupported content-type).
    const fastifyErr = error as { statusCode?: number; code?: string; message?: string };
    if (
      typeof fastifyErr.statusCode === "number" &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 500
    ) {
      const status = fastifyErr.statusCode;
      const mapped = new AppError(
        status === 413 ? "UPLOAD_TOO_LARGE" : "VALIDATION_ERROR",
        status === 413 ? "Request body exceeds allowed limit." : "Malformed request.",
        { statusCode: status },
      );
      log.warn("client request error", { errorCode: mapped.code, statusCode: status });
      return reply.status(mapped.statusCode).send(mapped.toEnvelope(traceId));
    }

    log.error("unhandled error", { error });
    const internal = new AppError("INTERNAL_ERROR", "An unexpected error occurred.");
    return reply.status(internal.statusCode).send(internal.toEnvelope(traceId));
  });

  // Attach correlation traceId + scoped structured logger to every request.
  app.addHook("onRequest", async (request, reply) => {
    const incoming = request.headers["x-trace-id"];
    const traceId =
      typeof incoming === "string" && UUID_REGEX.test(incoming) ? incoming : generateId();
    request.traceId = traceId;
    request.appLog = deps.logger.child({
      traceId,
      method: request.method,
      path: request.url.split("?")[0],
    });
    reply.header("x-trace-id", traceId);
  });

  app.addHook("onResponse", async (request, reply) => {
    if (request.url.startsWith("/health/")) return;
    request.appLog?.info("request completed", {
      statusCode: reply.statusCode,
      responseTimeMs: Math.round(reply.elapsedTime),
    });
  });

  // Liveness: process is alive (never fails on temporary downstream outage).
  app.get("/health/live", async (_request, reply) => {
    return reply.status(200).send({ status: "ok" });
  });

  // Readiness: required dependencies are reachable for this instance.
  app.get("/health/ready", async (request, reply) => {
    const checks = await deps.readiness.check();
    const healthy = Object.values(checks).every((status) => status === "ok");
    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? "ok" : "degraded",
      checks,
      traceId: request.traceId,
    });
  });

  let authModule: AuthModule | undefined;
  let notificationsModule: NotificationsModule | undefined;
  const rateLimiter = deps.rateLimiter ?? createTokenBucketRateLimiter();

  await app.register(
    async (v1) => {
      v1.get("/", async (request, reply) => {
        return reply.status(200).send({
          service: "fr4m3-api",
          version: "v1",
          traceId: request.traceId,
        });
      });

      if (deps.db && deps.auth) {
        authModule = createAuthModule({
          db: deps.db,
          logger: deps.logger,
          rateLimiter,
          ...deps.auth,
        });
        await v1.register(authModule.plugin, { prefix: "/auth" });

        const adminModule = createAdminModule({
          db: deps.db,
          auth: authModule,
          logger: deps.logger,
        });
        await v1.register(adminModule.plugin, { prefix: "/admin" });

        const videosModule = createVideosModule({
          db: deps.db,
          auth: authModule,
          logger: deps.logger,
        });
        await v1.register(videosModule.plugin, { prefix: "/videos" });

        const processingModule = createProcessingModule({
          db: deps.db,
          auth: authModule,
        });
        await v1.register(processingModule.plugin, { prefix: "/videos" });

        if (deps.storage && deps.uploads) {
          const uploadsModule = createUploadsModule({
            db: deps.db,
            auth: authModule,
            storage: deps.storage,
            rateLimiter,
            logger: deps.logger,
            ...deps.uploads,
          });
          await v1.register(uploadsModule.plugin, { prefix: "/videos" });
        }

        if (deps.notifications) {
          notificationsModule = createNotificationsModule({
            db: deps.db,
            logger: deps.logger,
            channels: deps.notifications.channels,
            ...(deps.notifications.webhookSecret !== undefined
              ? { webhookSecret: deps.notifications.webhookSecret }
              : {}),
            ...(deps.notifications.maxAttempts !== undefined
              ? { maxAttempts: deps.notifications.maxAttempts }
              : {}),
          });
          await v1.register(notificationsModule.plugin, { prefix: "/webhooks" });
        }
      }
    },
    { prefix: "/api/v1" },
  );

  return {
    app,
    ...(authModule !== undefined ? { auth: authModule } : {}),
    ...(notificationsModule !== undefined ? { notifications: notificationsModule } : {}),
  };
}
