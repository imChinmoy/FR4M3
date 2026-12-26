import type { FastifyPluginAsync } from "fastify";
import {
  completeUploadRequestSchema,
  createUploadRequestSchema,
  presignPartsRequestSchema,
  uuidSchema,
} from "@fr4m3/contracts";
import type { Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import type { RateLimiter } from "../../shared/rate-limiter.js";
import type { MediaStorageProvider } from "../../shared/storage/index.js";
import type { AuthModule } from "../auth/index.js";
import { createUploadsService } from "./internal/uploads-service.js";

export interface UploadsModuleOptions {
  db: Database;
  auth: AuthModule;
  storage: MediaStorageProvider;
  rateLimiter: RateLimiter;
  logger: Logger;
  maxUploadSizeBytes: number;
  partSizeBytes: number;
  uploadExpiryHours: number;
  presignTtlSeconds: number;
  admissionCapMbPerHour?: number;
  now?: () => Date;
}

export interface UploadsModule {
  plugin: FastifyPluginAsync;
}

/**
 * Deep uploads module (SOLID: depends ONLY on MediaStorageProvider abstraction).
 * Works identically across S3/MinIO/R2 multipart AND Cloudinary direct_signed uploads.
 */
export function createUploadsModule(options: UploadsModuleOptions): UploadsModule {
  const service = createUploadsService({
    db: options.db,
    storage: options.storage,
    rateLimiter: options.rateLimiter,
    logger: options.logger,
    maxUploadSizeBytes: options.maxUploadSizeBytes,
    partSizeBytes: options.partSizeBytes,
    uploadExpiryHours: options.uploadExpiryHours,
    presignTtlSeconds: options.presignTtlSeconds,
    ...(options.admissionCapMbPerHour !== undefined
      ? { admissionCapMbPerHour: options.admissionCapMbPerHour }
      : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  const plugin: FastifyPluginAsync = async (app) => {
    app.addHook("preHandler", options.auth.requireAuth);

    app.post("/:videoId/uploads", async (request, reply) => {
      const { videoId } = request.params as { videoId: string };
      const input = createUploadRequestSchema.parse(request.body);
      const session = await service.createSession(
        uuidSchema.parse(videoId),
        request.user!,
        input,
        request.traceId,
      );
      return reply.status(201).send(session);
    });

    app.post("/:videoId/uploads/:uploadId/parts/presign", async (request, reply) => {
      const { videoId, uploadId } = request.params as { videoId: string; uploadId: string };
      const input = presignPartsRequestSchema.parse(request.body);
      const res = await service.presignParts(
        uuidSchema.parse(videoId),
        uuidSchema.parse(uploadId),
        request.user!,
        input,
      );
      return reply.status(200).send(res);
    });

    app.get("/:videoId/uploads/:uploadId", async (request, reply) => {
      const { videoId, uploadId } = request.params as { videoId: string; uploadId: string };
      const res = await service.reconcileUpload(
        uuidSchema.parse(videoId),
        uuidSchema.parse(uploadId),
        request.user!,
      );
      return reply.status(200).send(res);
    });

    app.post("/:videoId/uploads/:uploadId/complete", async (request, reply) => {
      const { videoId, uploadId } = request.params as { videoId: string; uploadId: string };
      const input = completeUploadRequestSchema.parse(request.body);
      const idempotencyKeyHeader = request.headers["idempotency-key"];
      const idempotencyKey =
        typeof idempotencyKeyHeader === "string" && idempotencyKeyHeader.trim().length > 0
          ? idempotencyKeyHeader.trim()
          : undefined;

      const res = await service.completeUpload(
        uuidSchema.parse(videoId),
        uuidSchema.parse(uploadId),
        request.user!,
        input,
        idempotencyKey,
        request.traceId,
      );
      return reply.status(200).send(res);
    });

    app.delete("/:videoId/uploads/:uploadId", async (request, reply) => {
      const { videoId, uploadId } = request.params as { videoId: string; uploadId: string };
      await service.abortUpload(
        uuidSchema.parse(videoId),
        uuidSchema.parse(uploadId),
        request.user!,
        request.traceId,
      );
      return reply.status(204).send();
    });
  };

  return { plugin };
}
