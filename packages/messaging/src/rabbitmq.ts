import amqp, { type ChannelModel, type ConfirmChannel, type ConsumeMessage } from "amqplib";
import { messageEnvelopeSchema, type MessageEnvelope } from "@fr4m3/contracts";
import type { Logger } from "@fr4m3/logger";
import { EXCHANGES, QUEUES, RETRY_QUEUES, selectRetryQueue } from "./topology.js";

export interface MessagePublisher {
  publish(routingKey: string, envelope: MessageEnvelope, headers?: Record<string, unknown>): Promise<void>;
}

export interface ConsumeContext {
  envelope: MessageEnvelope;
  retryAttempt: number;
  rawHeaders: Record<string, unknown>;
}

export type ConsumeDisposition =
  | { action: "ack" }
  | { action: "retry"; nextAttempt: number; reason?: string }
  | { action: "dead-letter"; reason: string };

export interface RabbitMqBroker extends MessagePublisher {
  assertTopology(): Promise<void>;
  consume(
    queue: string,
    options: { prefetch: number; consumerTag?: string },
    handler: (ctx: ConsumeContext) => Promise<ConsumeDisposition>,
  ): Promise<{ cancel(): Promise<void> }>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * Deep RabbitMQ broker module:
 * Encapsulates topology assertion, publisher confirms, persistent messages,
 * manual acks, W3C traceparent headers, TTL retry routing, and DLQ handling.
 */
export async function createRabbitMqBroker(
  url: string,
  logger: Logger,
): Promise<RabbitMqBroker> {
  const connection: ChannelModel = await amqp.connect(url);
  const publishChannel: ConfirmChannel = await connection.createConfirmChannel();

  connection.on("error", (err) => {
    logger.error("rabbitmq connection error", { error: err });
  });
  publishChannel.on("error", (err) => {
    logger.error("rabbitmq publish channel error", { error: err });
  });

  async function assertTopology(): Promise<void> {
    await publishChannel.assertExchange(EXCHANGES.jobs, "direct", { durable: true });
    await publishChannel.assertExchange(EXCHANGES.dlx, "direct", { durable: true });

    await publishChannel.assertQueue(QUEUES.deadLetter, { durable: true });
    await publishChannel.bindQueue(QUEUES.deadLetter, EXCHANGES.dlx, QUEUES.deadLetter);

    for (const [workQueue, retryLadder] of Object.entries(RETRY_QUEUES)) {
      await publishChannel.assertQueue(workQueue, {
        durable: true,
        arguments: {
          "x-dead-letter-exchange": EXCHANGES.dlx,
          "x-dead-letter-routing-key": QUEUES.deadLetter,
        },
      });
      await publishChannel.bindQueue(workQueue, EXCHANGES.jobs, workQueue);

      for (const retry of retryLadder) {
        await publishChannel.assertQueue(retry.queue, {
          durable: true,
          arguments: {
            "x-message-ttl": retry.delayMs,
            "x-dead-letter-exchange": EXCHANGES.jobs,
            "x-dead-letter-routing-key": workQueue,
          },
        });
        await publishChannel.bindQueue(retry.queue, EXCHANGES.jobs, retry.queue);
      }
    }
  }

  async function publishToExchange(
    exchange: string,
    routingKey: string,
    envelope: MessageEnvelope,
    headers?: Record<string, unknown>,
  ): Promise<void> {
    const body = Buffer.from(JSON.stringify(envelope), "utf8");
    await new Promise<void>((resolve, reject) => {
      publishChannel.publish(
        exchange,
        routingKey,
        body,
        {
          persistent: true,
          contentType: "application/json",
          messageId: envelope.messageId,
          correlationId: envelope.correlationId,
          timestamp: Math.floor(Date.parse(envelope.occurredAt) / 1000) || Math.floor(Date.now() / 1000),
          headers: {
            traceparent: envelope.traceparent,
            schemaVersion: envelope.schemaVersion,
            ...(headers ?? {}),
          },
        },
        (err) => {
          if (err) reject(err);
          else resolve();
        },
      );
    });
  }

  async function publish(
    routingKey: string,
    envelope: MessageEnvelope,
    headers?: Record<string, unknown>,
  ): Promise<void> {
    await publishToExchange(EXCHANGES.jobs, routingKey, envelope, headers);
  }

  async function consume(
    queue: string,
    options: { prefetch: number; consumerTag?: string },
    handler: (ctx: ConsumeContext) => Promise<ConsumeDisposition>,
  ): Promise<{ cancel(): Promise<void> }> {
    const ch = await connection.createChannel();
    await ch.prefetch(Math.max(1, options.prefetch));

    const { consumerTag } = await ch.consume(
      queue,
      async (msg: ConsumeMessage | null) => {
        if (!msg) return;

        let envelope: MessageEnvelope;
        try {
          const parsed = JSON.parse(msg.content.toString("utf8"));
          envelope = messageEnvelopeSchema.parse(parsed);
        } catch (err) {
          logger.error("invalid message envelope; routing to DLQ", { queue, error: err });
          ch.nack(msg, false, false);
          return;
        }

        const rawHeaders = (msg.properties.headers ?? {}) as Record<string, unknown>;
        const retryAttempt =
          typeof rawHeaders["x-retry-attempt"] === "number" ? rawHeaders["x-retry-attempt"] : 0;

        try {
          const disposition = await handler({ envelope, retryAttempt, rawHeaders });

          if (disposition.action === "ack") {
            ch.ack(msg);
            return;
          }

          if (disposition.action === "retry") {
            const target = selectRetryQueue(queue, disposition.nextAttempt);
            if (target === QUEUES.deadLetter) {
              await publishToExchange(EXCHANGES.dlx, QUEUES.deadLetter, envelope, {
                "x-retry-attempt": disposition.nextAttempt,
                "x-failure-reason": disposition.reason ?? "attempts_exhausted",
                "x-original-queue": queue,
              });
            } else {
              await publishToExchange(EXCHANGES.jobs, target, envelope, {
                "x-retry-attempt": disposition.nextAttempt,
                "x-failure-reason": disposition.reason ?? "transient_error",
              });
            }
            ch.ack(msg);
            return;
          }

          // Explicit permanent failure -> DLQ with diagnostics.
          await publishToExchange(EXCHANGES.dlx, QUEUES.deadLetter, envelope, {
            "x-retry-attempt": retryAttempt,
            "x-failure-reason": disposition.reason,
            "x-original-queue": queue,
          });
          ch.ack(msg);
        } catch (err) {
          logger.error("unhandled consumer error; requeuing message", {
            queue,
            messageId: envelope.messageId,
            error: err,
          });
          ch.nack(msg, false, true);
        }
      },
      {
        noAck: false,
        ...(options.consumerTag !== undefined ? { consumerTag: options.consumerTag } : {}),
      },
    );

    return {
      async cancel() {
        await ch.cancel(consumerTag);
        await ch.close();
      },
    };
  }

  return {
    assertTopology,
    publish,
    consume,
    async ping() {
      try {
        await publishChannel.checkExchange(EXCHANGES.jobs);
        return true;
      } catch {
        return false;
      }
    },
    async close() {
      await publishChannel.close().catch(() => undefined);
      await connection.close().catch(() => undefined);
    },
  };
}
