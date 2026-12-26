import { generateId, transcodeJobPayloadSchema } from "@fr4m3/contracts";
import { and, eq, schema, type Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import type { ConsumeContext, ConsumeDisposition } from "@fr4m3/messaging";
import type { ConcurrencyLimiter } from "./concurrency.js";
import { claimJobLease, startLeaseHeartbeat } from "./lease.js";
import { executeTranscodeJob, type MediaProcessor } from "./runner.js";

export interface TranscoderRenditionOutput {
  rendition: string;
  manifestObjectKey: string;
  width: number;
  height: number;
  bitrateKbps: number;
  segmentCount: number;
  sizeBytes: number;
}

export interface TranscoderCompletionResult {
  durationSeconds: number;
  renditions: TranscoderRenditionOutput[];
}

export interface WorkerMediaProcessor extends MediaProcessor {
  processWithMetadata?(
    job: import("@fr4m3/contracts").TranscodeJobPayload,
    signal: AbortSignal,
  ): Promise<TranscoderCompletionResult>;
}

export interface TranscoderWorkerOptions {
  db: Database;
  logger: Logger;
  workerId: string;
  leaseSeconds: number;
  leaseRenewSeconds: number;
  limiter: ConcurrencyLimiter;
  processor: WorkerMediaProcessor;
  now?: () => Date;
}

/**
 * Reliable RabbitMQ consumer handler for `video.transcode`:
 * - Idempotent duplicate checks via PostgreSQL `jobs` table.
 * - Renewable leases with ownership-loss abort.
 * - Single-transaction publication barrier (`video_renditions` + `jobs=succeeded` +
 *   `videos=published` + `outbox` `video.processing.completed`).
 * - Terminal/permanent failures emit `outbox` `video.processing.failed` so owner is notified.
 */
export function createTranscoderHandler(options: TranscoderWorkerOptions) {
  const { db, logger, workerId, leaseSeconds, leaseRenewSeconds, limiter, processor } = options;
  const nowFn = options.now ?? (() => new Date());

  return async function handleMessage(ctx: ConsumeContext): Promise<ConsumeDisposition> {
    const parsed = transcodeJobPayloadSchema.safeParse(ctx.envelope.payload);
    if (!parsed.success) {
      logger.error("invalid transcode job payload; dead-lettering", {
        messageId: ctx.envelope.messageId,
      });
      return { action: "dead-letter", reason: "invalid_job_payload" };
    }

    const payload = parsed.data;
    const jobLog = logger.child({
      jobId: payload.jobId,
      videoId: payload.videoId,
      traceId: payload.traceId,
    });

    // 1. Check authoritative DB state (handles duplicate delivery safely).
    const [existingJob] = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.id, payload.jobId))
      .limit(1);

    if (!existingJob) {
      jobLog.warn("job row not found; acknowledging orphan message");
      return { action: "ack" };
    }

    if (existingJob.status === "succeeded" || existingJob.status === "cancelled") {
      jobLog.info("duplicate message for terminal job; acknowledging", {
        status: existingJob.status,
      });
      return { action: "ack" };
    }

    // 2. Claim lease atomically.
    const claimed = await claimJobLease(db, {
      jobId: payload.jobId,
      workerId,
      leaseSeconds,
      now: nowFn(),
    });

    if (!claimed) {
      // Another worker holds an unexpired lease; retry safely later.
      jobLog.info("job currently locked by another worker; scheduling retry");
      return {
        action: "retry",
        nextAttempt: ctx.retryAttempt + 1,
        reason: "lease_held_by_other_worker",
      };
    }

    const abortController = new AbortController();
    const heartbeat = startLeaseHeartbeat({
      db,
      jobId: payload.jobId,
      workerId,
      leaseSeconds,
      renewIntervalSeconds: leaseRenewSeconds,
      abortController,
      onLost: () => {
        jobLog.warn("lease ownership lost; aborting transcode");
      },
    });

    try {
      let metadata: TranscoderCompletionResult = { durationSeconds: 0, renditions: [] };
      const outcome = await limiter.run(() =>
        executeTranscodeJob(
          payload,
          {
            async process(job, signal) {
              if (processor.processWithMetadata) {
                metadata = await processor.processWithMetadata(job, signal);
              } else {
                await processor.process(job, signal);
              }
            },
          },
          logger,
          abortController.signal,
        ),
      );

      const now = nowFn();

      if (outcome.status === "succeeded") {
        const outboxId = generateId();

        await db.transaction(async (tx) => {
          const [videoRow] = await tx
            .select({
              id: schema.videos.id,
              ownerId: schema.videos.ownerId,
              title: schema.videos.title,
              ownerEmail: schema.users.email,
            })
            .from(schema.videos)
            .innerJoin(schema.users, eq(schema.users.id, schema.videos.ownerId))
            .where(eq(schema.videos.id, payload.videoId))
            .limit(1);

          for (const r of metadata.renditions) {
            await tx
              .insert(schema.videoRenditions)
              .values({
                id: generateId(),
                videoId: payload.videoId,
                version: payload.version,
                rendition: r.rendition,
                manifestObjectKey: r.manifestObjectKey,
                width: r.width,
                height: r.height,
                bitrateKbps: r.bitrateKbps,
                segmentCount: r.segmentCount,
                sizeBytes: BigInt(r.sizeBytes),
                status: "ready",
              })
              .onConflictDoNothing();
          }

          await tx
            .update(schema.jobs)
            .set({
              status: "succeeded",
              lockedBy: null,
              leaseUntil: null,
              finishedAt: now,
              updatedAt: now,
              errorCode: null,
              errorMessage: null,
            })
            .where(
              and(eq(schema.jobs.id, payload.jobId), eq(schema.jobs.lockedBy, workerId)),
            );

          await tx
            .update(schema.videos)
            .set({
              status: "published",
              publishedVersion: payload.version,
              durationSeconds: metadata.durationSeconds,
              updatedAt: now,
            })
            .where(eq(schema.videos.id, payload.videoId));

          if (videoRow) {
            const eventPayload = {
              eventId: outboxId,
              eventType: "video.processing.completed",
              videoId: videoRow.id,
              ownerId: videoRow.ownerId,
              ownerEmail: videoRow.ownerEmail,
              title: videoRow.title,
              status: "published",
              version: payload.version,
              durationSeconds: metadata.durationSeconds,
              renditions: metadata.renditions.map((r) => r.rendition),
              occurredAt: now.toISOString(),
              traceId: payload.traceId,
            };

            await tx.insert(schema.outbox).values({
              id: outboxId,
              aggregateType: "video",
              aggregateId: videoRow.id,
              eventType: "video.processing.completed",
              payload: {
                messageId: outboxId,
                messageType: "video.processing.completed",
                schemaVersion: 1,
                occurredAt: now.toISOString(),
                traceparent: ctx.envelope.traceparent,
                correlationId: payload.traceId,
                payload: eventPayload,
              },
            });
          }
        });

        jobLog.info("video published and completion notification queued");
        return { action: "ack" };
      }

      const attemptsExhausted = claimed.job.attempts >= claimed.job.maxAttempts;
      const isTerminal = outcome.status === "failed" || attemptsExhausted;

      if (isTerminal) {
        const outboxId = generateId();
        await db.transaction(async (tx) => {
          const [videoRow] = await tx
            .select({
              id: schema.videos.id,
              ownerId: schema.videos.ownerId,
              title: schema.videos.title,
              ownerEmail: schema.users.email,
            })
            .from(schema.videos)
            .innerJoin(schema.users, eq(schema.users.id, schema.videos.ownerId))
            .where(eq(schema.videos.id, payload.videoId))
            .limit(1);

          await tx
            .update(schema.jobs)
            .set({
              status: "failed",
              lockedBy: null,
              leaseUntil: null,
              finishedAt: now,
              updatedAt: now,
              errorCode: outcome.errorCode ?? "PROCESSING_FAILED",
              errorMessage: (outcome.errorMessage ?? "Processing failed").slice(0, 500),
            })
            .where(eq(schema.jobs.id, payload.jobId));

          await tx
            .update(schema.videos)
            .set({ status: "failed", updatedAt: now })
            .where(eq(schema.videos.id, payload.videoId));

          if (videoRow) {
            const eventPayload = {
              eventId: outboxId,
              eventType: "video.processing.failed",
              videoId: videoRow.id,
              ownerId: videoRow.ownerId,
              ownerEmail: videoRow.ownerEmail,
              title: videoRow.title,
              status: "failed",
              version: payload.version,
              renditions: [],
              errorCode: outcome.errorCode ?? "PROCESSING_FAILED",
              errorMessage: (outcome.errorMessage ?? "Processing failed").slice(0, 500),
              occurredAt: now.toISOString(),
              traceId: payload.traceId,
            };

            await tx.insert(schema.outbox).values({
              id: outboxId,
              aggregateType: "video",
              aggregateId: videoRow.id,
              eventType: "video.processing.failed",
              payload: {
                messageId: outboxId,
                messageType: "video.processing.failed",
                schemaVersion: 1,
                occurredAt: now.toISOString(),
                traceparent: ctx.envelope.traceparent,
                correlationId: payload.traceId,
                payload: eventPayload,
              },
            });
          }
        });

        return {
          action: "dead-letter",
          reason: outcome.errorCode ?? "PROCESSING_FAILED",
        };
      }

      // Transient failure with attempts remaining -> retry queue.
      await db
        .update(schema.jobs)
        .set({
          status: "retrying",
          lockedBy: null,
          leaseUntil: null,
          updatedAt: now,
          errorCode: outcome.errorCode ?? "TRANSIENT_PROCESSING_ERROR",
          errorMessage: (outcome.errorMessage ?? "Transient error").slice(0, 500),
        })
        .where(eq(schema.jobs.id, payload.jobId));

      return {
        action: "retry",
        nextAttempt: ctx.retryAttempt + 1,
        reason: outcome.errorCode ?? "TRANSIENT_PROCESSING_ERROR",
      };
    } finally {
      heartbeat.stop();
    }
  };
}
