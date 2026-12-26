import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateId, type VideoFinishedNotification } from "@fr4m3/contracts";
import { createDatabase, eq, like, schema, type DatabaseHandle } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createRabbitMqBroker, QUEUES, type RabbitMqBroker } from "@fr4m3/messaging";
import { createConcurrencyLimiter } from "../../../../transcoder/src/concurrency.js";
import { createTranscoderHandler } from "../../../../transcoder/src/worker.js";
import { createApiApp } from "../../app.js";
import { createNotificationsModule } from "../notifications/index.js";
import { createOutboxRelay } from "./index.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://fr4m3:fr4m3@localhost:5432/fr4m3";
const RABBITMQ_URL = process.env.RABBITMQ_URL ?? "amqp://guest:guest@localhost:5672";
const RUN_ID = generateId().slice(0, 8);

describe("end-to-end pipeline: PostgreSQL outbox -> RabbitMQ -> Transcoder -> SMTP/Webhook notification", () => {
  let dbHandle: DatabaseHandle;
  let broker: RabbitMqBroker;
  const logger = createLogger({
    service: "e2e-test",
    environment: "test",
    sink: { write: () => undefined },
  });

  beforeAll(async () => {
    dbHandle = createDatabase(DATABASE_URL, { maxConnections: 6 });
    await dbHandle.ping();
    broker = await createRabbitMqBroker(RABBITMQ_URL, logger);
    await broker.assertTopology();
  });

  afterAll(async () => {
    await broker.close();
    const testUsers = await dbHandle.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(like(schema.users.email, `pipe-${RUN_ID}-%@fr4m3.test`));

    for (const u of testUsers) {
      const vids = await dbHandle.db
        .select({ id: schema.videos.id })
        .from(schema.videos)
        .where(eq(schema.videos.ownerId, u.id));
      for (const v of vids) {
        const rows = await dbHandle.db
          .select({ id: schema.outbox.id })
          .from(schema.outbox)
          .where(eq(schema.outbox.aggregateId, v.id));
        for (const r of rows) {
          await dbHandle.db
            .delete(schema.processedEvents)
            .where(eq(schema.processedEvents.eventId, r.id));
        }
        await dbHandle.db.delete(schema.outbox).where(eq(schema.outbox.aggregateId, v.id));
      }
      await dbHandle.db.delete(schema.videos).where(eq(schema.videos.ownerId, u.id));
    }
    await dbHandle.db
      .delete(schema.users)
      .where(like(schema.users.email, `pipe-${RUN_ID}-%@fr4m3.test`));
    await dbHandle.close();
  });

  it("publishes via outbox relay, transcodes with lease, exposes /processing, and notifies SMTP + webhook once", async () => {
    const ownerId = generateId();
    const videoId = generateId();
    const jobId = generateId();
    const outboxId = generateId();
    const traceId = generateId();
    const email = `pipe-${RUN_ID}-owner@fr4m3.test`;

    await dbHandle.db.insert(schema.users).values({
      id: ownerId,
      email,
      passwordHash: "unused",
      role: "uploader",
    });
    await dbHandle.db.insert(schema.videos).values({
      id: videoId,
      ownerId,
      title: "Algorithms Lecture",
      visibility: "public",
      status: "processing",
      sourceObjectKey: `originals/${videoId}/1/source`,
    });
    await dbHandle.db.insert(schema.jobs).values({
      id: jobId,
      videoId,
      type: "transcode",
      rendition: "all",
      version: 1,
      status: "queued",
      attempts: 0,
      maxAttempts: 3,
    });
    await dbHandle.db.insert(schema.outbox).values({
      id: outboxId,
      aggregateType: "video",
      aggregateId: videoId,
      eventType: "video.transcode.requested",
      payload: {
        messageId: outboxId,
        messageType: "video.transcode.requested",
        schemaVersion: 1,
        occurredAt: new Date().toISOString(),
        traceparent: `00-${traceId.replaceAll("-", "")}-0000000000000001-01`,
        correlationId: traceId,
        payload: {
          jobId,
          videoId,
          type: "transcode",
          rendition: "all",
          version: 1,
          sourceObjectKey: `originals/${videoId}/1/source`,
          traceId,
        },
      },
    });

    // Proof Scenario #3: failed publish leaves sent_at NULL and increments attempts.
    const failingRelay = createOutboxRelay({
      db: dbHandle.db,
      publisher: {
        async publish() {
          throw new Error("rabbitmq temporarily unreachable");
        },
      },
      logger,
    });
    const failedBatch = await failingRelay.flushOnce();
    expect(failedBatch.failed).toBeGreaterThanOrEqual(1);
    const [stillUnsent] = await dbHandle.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.id, outboxId));
    expect(stillUnsent?.sentAt).toBeNull();
    expect(stillUnsent?.attempts).toBeGreaterThanOrEqual(1);

    // Real RabbitMQ relay publishes and confirms.
    const realRelay = createOutboxRelay({ db: dbHandle.db, publisher: broker, logger });
    const sentBatch = await realRelay.flushOnce();
    expect(sentBatch.sent).toBeGreaterThanOrEqual(1);

    // Wire transcoder consumer with metadata output.
    const transcodeDone = new Promise<void>((resolve) => {
      const handler = createTranscoderHandler({
        db: dbHandle.db,
        logger,
        workerId: "test-worker-1",
        leaseSeconds: 60,
        leaseRenewSeconds: 30,
        limiter: createConcurrencyLimiter(1),
        processor: {
          async process() {},
          async processWithMetadata(job) {
            return {
              durationSeconds: 300,
              renditions: [
                {
                  rendition: "360",
                  manifestObjectKey: `videos/${job.videoId}/1/360/index.m3u8`,
                  width: 640,
                  height: 360,
                  bitrateKbps: 896,
                  segmentCount: 50,
                  sizeBytes: 33_600_000,
                },
                {
                  rendition: "720",
                  manifestObjectKey: `videos/${job.videoId}/1/720/index.m3u8`,
                  width: 1280,
                  height: 720,
                  bitrateKbps: 2928,
                  segmentCount: 50,
                  sizeBytes: 109_800_000,
                },
              ],
            };
          },
        },
      });

      void broker
        .consume(QUEUES.transcode, { prefetch: 1 }, async (ctx) => {
          const disp = await handler(ctx);
          if ((ctx.envelope.payload as { jobId?: string }).jobId === jobId) {
            resolve();
          }
          return disp;
        })
        .then((c) => {
          transcodeConsumer = c;
        });
    });

    let transcodeConsumer: { cancel(): Promise<void> } | undefined;
    await transcodeDone;
    await transcodeConsumer?.cancel();

    // Verify durable published state in PostgreSQL.
    const [videoAfter] = await dbHandle.db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId));
    expect(videoAfter?.status).toBe("published");
    expect(videoAfter?.publishedVersion).toBe(1);
    expect(videoAfter?.durationSeconds).toBe(300);

    // Flush completion notification outbox row to RabbitMQ `video.notify`.
    await realRelay.flushOnce();

    // Consume `video.notify` with fake SMTP + Webhook channels.
    const delivered: VideoFinishedNotification[] = [];
    const smtpMock = vi.fn().mockImplementation(async (e: VideoFinishedNotification) => {
      delivered.push(e);
    });
    const webhookMock = vi.fn().mockResolvedValue(undefined);
    const notifModule = createNotificationsModule({
      db: dbHandle.db,
      logger,
      channels: [
        { name: "smtp", send: smtpMock },
        { name: "webhook", send: webhookMock },
      ],
    });

    let notifyConsumer: { cancel(): Promise<void> } | undefined;
    await new Promise<void>((resolve) => {
      void broker
        .consume(QUEUES.notify, { prefetch: 1 }, async (ctx) => {
          const disp = await notifModule.handleQueueMessage(ctx);
          if ((ctx.envelope.payload as { videoId?: string }).videoId === videoId) {
            resolve();
          }
          return disp;
        })
        .then((c) => {
          notifyConsumer = c;
        });
    });
    await notifyConsumer?.cancel();

    expect(smtpMock).toHaveBeenCalledTimes(1);
    expect(webhookMock).toHaveBeenCalledTimes(1);
    expect(delivered[0]?.ownerEmail).toBe(email);
    expect(delivered[0]?.renditions).toEqual(["360", "720"]);

    // Verify `GET /api/v1/videos/:videoId/processing` API response.
    const { app } = await createApiApp({
      logger,
      db: dbHandle.db,
      readiness: { check: async () => ({ postgres: "ok", rabbitmq: "ok" }) },
      auth: {
        accessSecret: "test-access-secret-at-least-32-chars-long",
        accessTokenTtlSeconds: 900,
        refreshTokenTtlSeconds: 3600,
        cookieSecure: false,
        allowedOrigins: ["http://localhost:3000"],
        passwordHasherOptions: { memoryCost: 4096, timeCost: 2, parallelism: 1 },
      },
    });

    const regRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: `pipe-${RUN_ID}-viewer@fr4m3.test`, password: "strong-password-123" },
    });
    const rawCookie = String(
      (Array.isArray(regRes.headers["set-cookie"])
        ? regRes.headers["set-cookie"][0]
        : regRes.headers["set-cookie"]) ?? "",
    ).split(";")[0]!;

    const procRes = await app.inject({
      method: "GET",
      url: `/api/v1/videos/${videoId}/processing`,
      headers: { cookie: rawCookie },
    });
    expect(procRes.statusCode).toBe(200);
    expect(procRes.json().videoStatus).toBe("published");
    expect(procRes.json().renditions).toHaveLength(2);
    expect(procRes.json().jobs[0].status).toBe("succeeded");

    await app.close();
  });
});
