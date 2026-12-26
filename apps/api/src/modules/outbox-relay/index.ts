import { messageEnvelopeSchema } from "@fr4m3/contracts";
import { asc, eq, isNull, schema, sql, type Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import { routeEventToQueue, type MessagePublisher } from "@fr4m3/messaging";

export interface OutboxRelayOptions {
  db: Database;
  publisher: MessagePublisher;
  logger: Logger;
  pollIntervalMs?: number;
  batchSize?: number;
  now?: () => Date;
}

export interface OutboxRelayHandle {
  /** Runs one relay batch; exposed directly for deterministic integration testing. */
  flushOnce(): Promise<{ sent: number; failed: number }>;
  start(): void;
  stop(): Promise<void>;
}

/**
 * Transactional Outbox Relay (ADR-005):
 * Claims unsent rows via `FOR UPDATE SKIP LOCKED`, publishes persistent messages
 * with publisher confirms, and sets `sent_at` only after confirmation.
 */
export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelayHandle {
  const { db, publisher, logger } = options;
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const batchSize = options.batchSize ?? 25;
  const nowFn = options.now ?? (() => new Date());

  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let inFlight: Promise<unknown> | undefined;

  async function flushOnce(): Promise<{ sent: number; failed: number }> {
    let sent = 0;
    let failed = 0;

    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(schema.outbox)
        .where(isNull(schema.outbox.sentAt))
        .orderBy(asc(schema.outbox.createdAt))
        .limit(batchSize)
        .for("update", { skipLocked: true });

      for (const row of rows) {
        const routingKey = routeEventToQueue(row.eventType);
        if (!routingKey) {
          await tx
            .update(schema.outbox)
            .set({
              attempts: sql`${schema.outbox.attempts} + 1`,
              lastError: `Unroutable event type: ${row.eventType}`,
              sentAt: nowFn(),
            })
            .where(eq(schema.outbox.id, row.id));
          logger.warn("outbox skipped unroutable event type", {
            outboxId: row.id,
            eventType: row.eventType,
          });
          continue;
        }

        try {
          const envelope = messageEnvelopeSchema.parse(row.payload);
          await publisher.publish(routingKey, envelope);
          await tx
            .update(schema.outbox)
            .set({
              sentAt: nowFn(),
              attempts: sql`${schema.outbox.attempts} + 1`,
              lastError: null,
            })
            .where(eq(schema.outbox.id, row.id));
          sent += 1;
        } catch (err) {
          failed += 1;
          const message = err instanceof Error ? err.message : "Unknown publish error";
          await tx
            .update(schema.outbox)
            .set({
              attempts: sql`${schema.outbox.attempts} + 1`,
              lastError: message.slice(0, 500),
            })
            .where(eq(schema.outbox.id, row.id));
          logger.warn("outbox publish failed; will retry", {
            outboxId: row.id,
            routingKey,
            error: err,
          });
        }
      }
    });

    return { sent, failed };
  }

  function scheduleNext(): void {
    if (!running) return;
    timer = setTimeout(() => {
      inFlight = flushOnce()
        .catch((err) => {
          logger.error("outbox relay tick error", { error: err });
        })
        .finally(() => {
          scheduleNext();
        });
    }, pollIntervalMs);
    timer.unref();
  }

  return {
    flushOnce,
    start() {
      if (running) return;
      running = true;
      logger.info("outbox relay started", { pollIntervalMs, batchSize });
      scheduleNext();
    },
    async stop() {
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (inFlight) {
        await inFlight;
      }
      logger.info("outbox relay stopped");
    },
  };
}
