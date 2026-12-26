import { and, eq, schema, type Database } from "@fr4m3/db";
import type { VideoFinishedNotification } from "@fr4m3/contracts";
import type { Logger } from "@fr4m3/logger";
import type { NotificationChannel } from "./channel.js";

/**
 * Dispatches video-finished notifications across all registered channels with
 * per-channel idempotency recorded in `processed_events`.
 *
 * If SMTP succeeds and the webhook fails, retrying the RabbitMQ message skips
 * SMTP (no duplicate email!) and retries only the failed webhook channel.
 */
export function createNotificationDispatcher(
  db: Database,
  channels: readonly NotificationChannel[],
  logger: Logger,
) {
  return {
    async dispatch(event: VideoFinishedNotification): Promise<{
      sentChannels: string[];
      skippedChannels: string[];
    }> {
      const sentChannels: string[] = [];
      const skippedChannels: string[] = [];

      if (channels.length === 0) {
        logger.info("no notification channels configured; skipping delivery", {
          eventId: event.eventId,
          videoId: event.videoId,
          status: event.status,
        });
        return { sentChannels, skippedChannels };
      }

      for (const channel of channels) {
        const consumerName = `video-notifier:${channel.name}`;
        const [alreadyProcessed] = await db
          .select({ eventId: schema.processedEvents.eventId })
          .from(schema.processedEvents)
          .where(
            and(
              eq(schema.processedEvents.consumerName, consumerName),
              eq(schema.processedEvents.eventId, event.eventId),
            ),
          )
          .limit(1);

        if (alreadyProcessed) {
          skippedChannels.push(channel.name);
          continue;
        }

        await channel.send(event);

        await db
          .insert(schema.processedEvents)
          .values({ consumerName, eventId: event.eventId })
          .onConflictDoNothing();

        sentChannels.push(channel.name);
        logger.info("notification delivered", {
          channel: channel.name,
          eventId: event.eventId,
          videoId: event.videoId,
          eventType: event.eventType,
          traceId: event.traceId,
        });
      }

      return { sentChannels, skippedChannels };
    },
  };
}

export type NotificationDispatcher = ReturnType<typeof createNotificationDispatcher>;
