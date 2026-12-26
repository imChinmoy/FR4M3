import {
  AppError,
  generateId,
  type CompleteUploadRequest,
  type CreateUploadRequest,
  type PresignPartsRequest,
} from "@fr4m3/contracts";
import { and, eq, inArray, schema, type Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import { hashIdempotencyPayload, lookupIdempotentResponse } from "../../../shared/idempotency.js";
import type { RateLimiter } from "../../../shared/rate-limiter.js";
import {
  isMultipartProvider,
  type MediaStorageProvider,
} from "../../../shared/storage/index.js";
import type { AuthUser } from "../../auth/index.js";

export interface UploadsServiceDeps {
  db: Database;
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

const ACTIVE_UPLOAD_STATUSES = ["initiated", "uploading"] as const;

export function createUploadsService(deps: UploadsServiceDeps) {
  const { db, storage, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());
  const admissionCapMb = deps.admissionCapMbPerHour ?? 4096; // 4 GiB/hr burst+refill default

  async function requireOwnedVideo(videoId: string, user: AuthUser) {
    const [video] = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId))
      .limit(1);

    if (!video || video.status === "deleted") {
      throw new AppError("VIDEO_NOT_FOUND", "Video not found.");
    }
    if (user.role !== "admin" && video.ownerId !== user.id) {
      throw new AppError("FORBIDDEN", "You do not have permission to upload to this video.");
    }
    return video;
  }

  async function requireOwnedUpload(videoId: string, uploadId: string, user: AuthUser) {
    const video = await requireOwnedVideo(videoId, user);
    const [upload] = await db
      .select()
      .from(schema.uploads)
      .where(and(eq(schema.uploads.id, uploadId), eq(schema.uploads.videoId, videoId)))
      .limit(1);

    if (!upload) {
      throw new AppError("UPLOAD_NOT_FOUND", "Upload session not found.");
    }
    return { video, upload };
  }

  return {
    async createSession(
      videoId: string,
      user: AuthUser,
      input: CreateUploadRequest,
      traceId: string,
    ) {
      if (input.expectedSizeBytes > deps.maxUploadSizeBytes) {
        throw new AppError(
          "UPLOAD_TOO_LARGE",
          `Upload size exceeds limit of ${deps.maxUploadSizeBytes} bytes.`,
        );
      }

      // Weighted Token Bucket admission control (cost = MiB requested).
      const costMb = Math.max(1, Math.ceil(input.expectedSizeBytes / (1024 * 1024)));
      const limit = await deps.rateLimiter.consume(
        `upload:admission:${user.id}`,
        admissionCapMb,
        3600,
        costMb,
      );
      if (!limit.allowed) {
        throw new AppError("RATE_LIMITED", "Upload quota exceeded. Please try again later.", {
          details: { retryAfterSeconds: limit.retryAfterSeconds },
        });
      }

      const video = await requireOwnedVideo(videoId, user);
      if (video.status !== "uploading") {
        throw new AppError(
          "INVALID_STATE_TRANSITION",
          `Cannot start upload for video in status "${video.status}".`,
        );
      }

      const active = await db
        .select({ id: schema.uploads.id })
        .from(schema.uploads)
        .where(
          and(
            eq(schema.uploads.videoId, videoId),
            inArray(schema.uploads.status, [...ACTIVE_UPLOAD_STATUSES]),
          ),
        )
        .limit(1);

      if (active.length > 0) {
        throw new AppError("UPLOAD_ALREADY_ACTIVE", "An active upload session already exists.");
      }

      const initiated = await storage.initiateUpload({
        objectKey: video.sourceObjectKey,
        contentType: input.contentType,
        expectedSizeBytes: input.expectedSizeBytes,
        partSizeBytes: deps.partSizeBytes,
        initialPartCount: input.initialPartCount,
        presignExpiresInSeconds: deps.presignTtlSeconds,
      });

      const uploadId = generateId();
      const expiresAt = new Date(nowFn().getTime() + deps.uploadExpiryHours * 3600 * 1000);

      await db.insert(schema.uploads).values({
        id: uploadId,
        videoId,
        storageUploadId: initiated.storageUploadId,
        objectKey: initiated.objectKey,
        expectedSize: BigInt(input.expectedSizeBytes),
        status: "initiated",
        expiresAt,
      });

      logger.info("upload session created", {
        uploadId,
        videoId,
        provider: storage.name,
        strategy: initiated.strategy,
        expectedSizeBytes: input.expectedSizeBytes,
        traceId,
      });

      if (initiated.strategy === "multipart") {
        return {
          uploadId,
          provider: storage.name,
          strategy: initiated.strategy,
          partSizeBytes: initiated.partSizeBytes,
          totalParts: initiated.totalParts,
          expiresAt: expiresAt.toISOString(),
          parts: initiated.parts,
        };
      }

      return {
        uploadId,
        provider: storage.name,
        strategy: initiated.strategy,
        expiresAt: expiresAt.toISOString(),
        uploadUrl: initiated.uploadUrl,
        fields: initiated.fields,
      };
    },

    async presignParts(
      videoId: string,
      uploadId: string,
      user: AuthUser,
      input: PresignPartsRequest,
    ) {
      if (!isMultipartProvider(storage)) {
        throw new AppError(
          "UPLOAD_PROVIDER_MISMATCH",
          `Provider "${storage.name}" does not support multipart part presigning.`,
        );
      }

      const { upload } = await requireOwnedUpload(videoId, uploadId, user);
      if (upload.status !== "initiated" && upload.status !== "uploading") {
        throw new AppError("UPLOAD_EXPIRED", `Upload is no longer active (${upload.status}).`);
      }
      if (upload.expiresAt <= nowFn()) {
        throw new AppError("UPLOAD_EXPIRED", "Upload session has expired.");
      }

      const totalParts = Math.ceil(Number(upload.expectedSize) / deps.partSizeBytes);
      const outOfRange = input.partNumbers.find((p) => p > totalParts);
      if (outOfRange !== undefined) {
        throw new AppError("VALIDATION_ERROR", `Part number ${outOfRange} exceeds totalParts (${totalParts}).`);
      }

      const parts = await storage.presignParts({
        objectKey: upload.objectKey,
        storageUploadId: upload.storageUploadId,
        partNumbers: input.partNumbers,
        expiresInSeconds: deps.presignTtlSeconds,
      });

      return { uploadId, parts };
    },

    async reconcileUpload(videoId: string, uploadId: string, user: AuthUser) {
      const { upload } = await requireOwnedUpload(videoId, uploadId, user);
      if (!isMultipartProvider(storage)) {
        return {
          uploadId: upload.id,
          provider: storage.name,
          strategy: storage.strategy,
          status: upload.status,
          expiresAt: upload.expiresAt.toISOString(),
          uploadedParts: [],
        };
      }

      if (upload.status !== "initiated" && upload.status !== "uploading") {
        return {
          uploadId: upload.id,
          provider: storage.name,
          strategy: storage.strategy,
          status: upload.status,
          expiresAt: upload.expiresAt.toISOString(),
          uploadedParts: [],
        };
      }

      const uploadedParts = await storage.listUploadedParts({
        objectKey: upload.objectKey,
        storageUploadId: upload.storageUploadId,
      });

      if (uploadedParts.length > 0 && upload.status === "initiated") {
        await db
          .update(schema.uploads)
          .set({ status: "uploading", updatedAt: nowFn() })
          .where(eq(schema.uploads.id, upload.id));
      }

      return {
        uploadId: upload.id,
        provider: storage.name,
        strategy: storage.strategy,
        status: uploadedParts.length > 0 && upload.status === "initiated" ? "uploading" : upload.status,
        expiresAt: upload.expiresAt.toISOString(),
        uploadedParts,
      };
    },

    async completeUpload(
      videoId: string,
      uploadId: string,
      user: AuthUser,
      input: CompleteUploadRequest,
      idempotencyKey: string | undefined,
      traceId: string,
    ) {
      const routeKey = `POST /api/v1/videos/:videoId/uploads/${uploadId}/complete`;
      const requestHash = hashIdempotencyPayload(input);
      const now = nowFn();

      if (idempotencyKey) {
        const cached = await lookupIdempotentResponse<{
          uploadId: string;
          videoId: string;
          status: string;
          videoStatus: string;
          jobId: string;
        }>(db, {
          userId: user.id,
          route: routeKey,
          idempotencyKey,
          requestHash,
          now,
        });
        if (cached) {
          return cached.body;
        }
      }

      const { video, upload } = await requireOwnedUpload(videoId, uploadId, user);

      // Idempotent repeat even without Idempotency-Key when already completed.
      if (upload.status === "completed") {
        const [job] = await db
          .select({ id: schema.jobs.id })
          .from(schema.jobs)
          .where(
            and(
              eq(schema.jobs.videoId, videoId),
              eq(schema.jobs.type, "transcode"),
              eq(schema.jobs.version, 1),
            ),
          )
          .limit(1);

        return {
          uploadId: upload.id,
          videoId: video.id,
          status: "completed",
          videoStatus: video.status,
          jobId: job?.id ?? "",
        };
      }

      if (upload.status !== "initiated" && upload.status !== "uploading") {
        throw new AppError("UPLOAD_EXPIRED", `Upload cannot be completed in status "${upload.status}".`);
      }
      if (upload.expiresAt <= now) {
        await db
          .update(schema.uploads)
          .set({ status: "expired", updatedAt: now })
          .where(eq(schema.uploads.id, upload.id));
        throw new AppError("UPLOAD_EXPIRED", "Upload session has expired.");
      }

      const verified = await storage.completeUpload({
        objectKey: upload.objectKey,
        storageUploadId: upload.storageUploadId,
        request: input,
      });

      if (verified.sizeBytes > deps.maxUploadSizeBytes) {
        throw new AppError(
          "UPLOAD_TOO_LARGE",
          `Uploaded object exceeds limit of ${deps.maxUploadSizeBytes} bytes.`,
        );
      }

      const jobId = generateId();
      const outboxId = generateId();
      const responseBody = {
        uploadId: upload.id,
        videoId: video.id,
        status: "completed",
        videoStatus: "processing",
        jobId,
      };

      // Atomic transactional outbox: upload completed + video processing + job + outbox committed together.
      await db.transaction(async (tx) => {
        await tx
          .update(schema.uploads)
          .set({
            status: "completed",
            completedSize: BigInt(verified.sizeBytes),
            updatedAt: now,
          })
          .where(eq(schema.uploads.id, upload.id));

        await tx
          .update(schema.videos)
          .set({
            status: "processing",
            sourceObjectKey: verified.objectKey,
            updatedAt: now,
          })
          .where(eq(schema.videos.id, video.id));

        await tx.insert(schema.jobs).values({
          id: jobId,
          videoId: video.id,
          type: "transcode",
          rendition: "all",
          version: 1,
          status: "queued",
          attempts: 0,
          maxAttempts: 3,
        });

        await tx.insert(schema.outbox).values({
          id: outboxId,
          aggregateType: "video",
          aggregateId: video.id,
          eventType: "video.transcode.requested",
          payload: {
            messageId: outboxId,
            messageType: "video.transcode.requested",
            schemaVersion: 1,
            occurredAt: now.toISOString(),
            traceparent: `00-${traceId.replaceAll("-", "")}-0000000000000001-01`,
            correlationId: traceId,
            payload: {
              jobId,
              videoId: video.id,
              type: "transcode",
              rendition: "all",
              version: 1,
              sourceObjectKey: verified.objectKey,
              provider: storage.name,
              traceId,
            },
          },
        });

        if (idempotencyKey) {
          await tx
            .insert(schema.idempotencyKeys)
            .values({
              userId: user.id,
              route: routeKey,
              idempotencyKey,
              requestHash,
              responseStatus: 200,
              responseBody,
              expiresAt: new Date(now.getTime() + 24 * 3600 * 1000),
            })
            .onConflictDoNothing();
        }
      });

      logger.info("upload completed and transcode job queued", {
        uploadId: upload.id,
        videoId: video.id,
        jobId,
        provider: storage.name,
        completedSizeBytes: verified.sizeBytes,
        traceId,
      });

      return responseBody;
    },

    async abortUpload(videoId: string, uploadId: string, user: AuthUser, traceId: string) {
      const { upload } = await requireOwnedUpload(videoId, uploadId, user);
      if (upload.status === "aborted") {
        return;
      }
      if (upload.status === "completed") {
        throw new AppError(
          "INVALID_STATE_TRANSITION",
          "Cannot abort an already completed upload.",
        );
      }

      await storage.abortUpload({
        objectKey: upload.objectKey,
        storageUploadId: upload.storageUploadId,
      });

      await db
        .update(schema.uploads)
        .set({ status: "aborted", updatedAt: nowFn() })
        .where(eq(schema.uploads.id, upload.id));

      logger.info("upload aborted", { uploadId: upload.id, videoId, traceId });
    },
  };
}

export type UploadsService = ReturnType<typeof createUploadsService>;
