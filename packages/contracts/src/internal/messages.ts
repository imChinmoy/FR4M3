import { z } from "zod";
import { jobTypeSchema } from "./domain.js";

export const uuidSchema = z.string().uuid();

export const messageEnvelopeSchema = z.object({
  messageId: uuidSchema,
  messageType: z.string().min(1),
  schemaVersion: z.number().int().positive(),
  occurredAt: z.string().datetime({ offset: true }),
  traceparent: z.string().min(1),
  correlationId: uuidSchema,
  payload: z.record(z.unknown()),
});
export type MessageEnvelope = z.infer<typeof messageEnvelopeSchema>;

export const transcodeJobPayloadSchema = z.object({
  jobId: uuidSchema,
  videoId: uuidSchema,
  type: jobTypeSchema,
  rendition: z.string().min(1).default("all"),
  version: z.number().int().positive(),
  sourceObjectKey: z.string().min(1),
  traceId: uuidSchema,
});
export type TranscodeJobPayload = z.infer<typeof transcodeJobPayloadSchema>;

export const watchEventSchema = z.object({
  eventId: uuidSchema,
  eventType: z.literal("video.heartbeat"),
  schemaVersion: z.literal(1),
  occurredAt: z.string().datetime({ offset: true }),
  userId: uuidSchema,
  videoId: uuidSchema,
  sessionId: uuidSchema,
  positionSeconds: z.number().int().nonnegative(),
  watchedSeconds: z.number().int().nonnegative().max(300),
  client: z.object({
    platform: z.string().min(1),
    playerVersion: z.string().min(1),
  }),
});
export type WatchEvent = z.infer<typeof watchEventSchema>;

export const createUploadRequestSchema = z.object({
  expectedSizeBytes: z.number().int().positive(),
  contentType: z.string().min(1),
  initialPartCount: z.number().int().positive().max(50).default(10),
});
export type CreateUploadRequest = z.infer<typeof createUploadRequestSchema>;

export const presignPartsRequestSchema = z.object({
  partNumbers: z.array(z.number().int().positive().max(10_000)).min(1).max(50),
});
export type PresignPartsRequest = z.infer<typeof presignPartsRequestSchema>;

export const completeUploadRequestSchema = z.discriminatedUnion("strategy", [
  z.object({
    strategy: z.literal("multipart"),
    parts: z
      .array(
        z.object({
          partNumber: z.number().int().positive().max(10_000),
          etag: z.string().min(1),
        }),
      )
      .min(1),
  }),
  z.object({
    strategy: z.literal("direct_signed"),
    assetRef: z.string().min(1).optional(),
    version: z.union([z.number().int().positive(), z.string().min(1)]).optional(),
  }),
]);
export type CompleteUploadRequest = z.infer<typeof completeUploadRequestSchema>;

export const heartbeatRequestSchema = z.object({
  eventId: uuidSchema,
  sessionId: uuidSchema,
  positionSeconds: z.number().int().nonnegative(),
  watchedSeconds: z.number().int().nonnegative().max(300),
  occurredAt: z.string().datetime({ offset: true }),
});
export type HeartbeatRequest = z.infer<typeof heartbeatRequestSchema>;
