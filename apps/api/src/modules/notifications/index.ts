import type { FastifyPluginAsync } from "fastify";
import {
  AppError,
  generateId,
  videoFinishedNotificationSchema,
  webhookProcessingCallbackSchema,
} from "@fr4m3/contracts";
import { eq, schema, type Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import type { ConsumeContext, ConsumeDisposition } from "@fr4m3/messaging";
import type { NotificationChannel } from "./internal/channel.js";
import {
  createNotificationDispatcher,
  type NotificationDispatcher,
} from "./internal/dispatcher.js";
import { verifyWebhookSignature } from "./internal/signature.js";

export interface NotificationsModuleOptions {
  db: Database;
  logger: Logger;
  channels: readonly NotificationChannel[];
  webhookSecret?: string;
  maxAttempts?: number;
}

export interface NotificationsModule {
  dispatcher: NotificationDispatcher;
  /** RabbitMQ consumer handler for the `video.notify` queue. */
  handleQueueMessage(ctx: ConsumeContext): Promise<ConsumeDisposition>;
  /** Fastify plugin exposing `POST /api/v1/webhooks/processing` (HMAC-SHA256 verified). */
  plugin: FastifyPluginAsync;
}

/**
 * Deep notifications module:
 * Handles both outbound SMTP/webhook notifications (via RabbitMQ `video.notify`)
 * and HMAC-verified inbound completion webhooks from external media pipelines.
 */
export function createNotificationsModule(options: NotificationsModuleOptions): NotificationsModule {
  const { db, logger, channels, webhookSecret } = options;
  const maxAttempts = options.maxAttempts ?? 2;
  const dispatcher = createNotificationDispatcher(db, channels, logger);

  async function handleQueueMessage(ctx: ConsumeContext): Promise<ConsumeDisposition> {
    const parsed = videoFinishedNotificationSchema.safeParse(ctx.envelope.payload);
    if (!parsed.success) {
      logger.error("invalid notification payload; sending to DLQ", {
        messageId: ctx.envelope.messageId,
      });
      return { action: "dead-letter", reason: "invalid_notification_payload" };
    }

    try {
      await dispatcher.dispatch(parsed.data);
      return { action: "ack" };
    } catch (err) {
      const nextAttempt = ctx.retryAttempt + 1;
      const reason = err instanceof Error ? err.message : "notification_delivery_error";
      logger.warn("notification delivery failed", {
        eventId: parsed.data.eventId,
        videoId: parsed.data.videoId,
        nextAttempt,
        error: err,
      });
      if (nextAttempt > maxAttempts) {
        return { action: "dead-letter", reason };
      }
      return { action: "retry", nextAttempt, reason };
    }
  }

  const plugin: FastifyPluginAsync = async (app) => {
    app.post("/processing", async (request, reply) => {
      if (!webhookSecret) {
        throw new AppError(
          "DEPENDENCY_UNAVAILABLE",
          "Inbound webhook secret is not configured.",
          { statusCode: 503 },
        );
      }

      const rawBody = JSON.stringify(request.body ?? {});
      const timestampHeader = request.headers["x-fr4m3-timestamp"];
      const signatureHeader = request.headers["x-fr4m3-signature"];
      const valid = verifyWebhookSignature({
        timestampHeader: typeof timestampHeader === "string" ? timestampHeader : undefined,
        signatureHeader: typeof signatureHeader === "string" ? signatureHeader : undefined,
        rawBody,
        secret: webhookSecret,
      });

      if (!valid) {
        throw new AppError("INVALID_WEBHOOK_SIGNATURE", "Webhook signature verification failed.");
      }

      const payload = webhookProcessingCallbackSchema.parse(request.body);
      const [videoRow] = await db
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

      if (!videoRow) {
        throw new AppError("VIDEO_NOT_FOUND", "Video not found.");
      }

      const notificationEvent = {
        eventId: payload.eventId,
        eventType:
          payload.status === "published"
            ? ("video.processing.completed" as const)
            : ("video.processing.failed" as const),
        videoId: videoRow.id,
        ownerId: videoRow.ownerId,
        ownerEmail: videoRow.ownerEmail,
        title: videoRow.title,
        status: payload.status,
        version: payload.version,
        ...(payload.durationSeconds !== undefined ? { durationSeconds: payload.durationSeconds } : {}),
        renditions: payload.renditions,
        ...(payload.errorCode !== undefined ? { errorCode: payload.errorCode } : {}),
        ...(payload.errorMessage !== undefined ? { errorMessage: payload.errorMessage } : {}),
        occurredAt: payload.occurredAt,
        traceId: request.traceId,
      };

      const outboxId = generateId();
      await db.transaction(async (tx) => {
        await tx
          .update(schema.videos)
          .set({
            status: payload.status,
            ...(payload.status === "published" ? { publishedVersion: payload.version } : {}),
            ...(payload.durationSeconds != null
              ? { durationSeconds: payload.durationSeconds }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.videos.id, videoRow.id));

        await tx.insert(schema.outbox).values({
          id: outboxId,
          aggregateType: "video",
          aggregateId: videoRow.id,
          eventType: notificationEvent.eventType,
          payload: {
            messageId: outboxId,
            messageType: notificationEvent.eventType,
            schemaVersion: 1,
            occurredAt: payload.occurredAt,
            traceparent: `00-${request.traceId.replaceAll("-", "")}-0000000000000001-01`,
            correlationId: request.traceId,
            payload: notificationEvent,
          },
        });
      });

      return reply.status(202).send({ accepted: true, eventId: payload.eventId });
    });
  };

  return { dispatcher, handleQueueMessage, plugin };
}

export { createSmtpNotifier, formatNotificationEmail } from "./adapters/smtp-notifier.js";
export { createWebhookNotifier } from "./adapters/webhook-notifier.js";
export { signWebhookPayload, verifyWebhookSignature } from "./internal/signature.js";
export type { NotificationChannel } from "./internal/channel.js";
export type { NotificationDispatcher } from "./internal/dispatcher.js";
