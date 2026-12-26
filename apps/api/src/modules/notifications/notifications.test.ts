import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateId, type VideoFinishedNotification } from "@fr4m3/contracts";
import { createDatabase, eq, like, schema, type DatabaseHandle } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createApiApp } from "../../app.js";
import {
  createNotificationsModule,
  formatNotificationEmail,
  signWebhookPayload,
  verifyWebhookSignature,
  createWebhookNotifier,
} from "./index.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://fr4m3:fr4m3@localhost:5432/fr4m3";
const WEBHOOK_SECRET = "test-webhook-secret-at-least-16-chars";
const RUN_ID = generateId().slice(0, 8);

describe("notifications module (SMTP, signed webhooks, per-channel idempotency)", () => {
  let dbHandle: DatabaseHandle;

  beforeAll(async () => {
    dbHandle = createDatabase(DATABASE_URL, { maxConnections: 4 });
    await dbHandle.ping();
  });

  afterAll(async () => {
    const testUsers = await dbHandle.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(like(schema.users.email, `notif-${RUN_ID}-%@fr4m3.test`));

    for (const u of testUsers) {
      const vids = await dbHandle.db
        .select({ id: schema.videos.id })
        .from(schema.videos)
        .where(eq(schema.videos.ownerId, u.id));
      for (const v of vids) {
        await dbHandle.db.delete(schema.outbox).where(eq(schema.outbox.aggregateId, v.id));
      }
      await dbHandle.db.delete(schema.videos).where(eq(schema.videos.ownerId, u.id));
    }
    await dbHandle.db
      .delete(schema.users)
      .where(like(schema.users.email, `notif-${RUN_ID}-%@fr4m3.test`));
    await dbHandle.close();
  });

  it("signs and verifies HMAC-SHA256 webhook signatures with replay protection", () => {
    const nowMs = Date.parse("2026-12-26T12:00:00Z");
    const ts = String(Math.floor(nowMs / 1000));
    const body = JSON.stringify({ hello: "world" });
    const sig = signWebhookPayload(ts, body, WEBHOOK_SECRET);

    expect(
      verifyWebhookSignature({
        timestampHeader: ts,
        signatureHeader: sig,
        rawBody: body,
        secret: WEBHOOK_SECRET,
        nowMs,
      }),
    ).toBe(true);

    // Tampered body fails.
    expect(
      verifyWebhookSignature({
        timestampHeader: ts,
        signatureHeader: sig,
        rawBody: JSON.stringify({ hello: "tampered" }),
        secret: WEBHOOK_SECRET,
        nowMs,
      }),
    ).toBe(false);

    // Expired timestamp fails (replay protection).
    expect(
      verifyWebhookSignature({
        timestampHeader: String(Number(ts) - 600),
        signatureHeader: sig,
        rawBody: body,
        secret: WEBHOOK_SECRET,
        nowMs,
      }),
    ).toBe(false);
  });

  it("formats HTML-safe SMTP notifications and signs outbound webhooks", async () => {
    const event: VideoFinishedNotification = {
      eventId: generateId(),
      eventType: "video.processing.completed",
      videoId: generateId(),
      ownerId: generateId(),
      ownerEmail: "prof@fr4m3.test",
      title: `OS <Lecture 1> & "Intro"`,
      status: "published",
      version: 1,
      durationSeconds: 600,
      renditions: ["360", "720"],
      occurredAt: "2026-12-26T12:00:00Z",
      traceId: generateId(),
    };

    const email = formatNotificationEmail(event);
    expect(email.subject).toContain("ready to stream");
    expect(email.html).toContain("&lt;Lecture 1&gt;");
    expect(email.html).not.toContain("<Lecture 1>");

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const webhook = createWebhookNotifier({
      url: "https://receiver.example/hook",
      secret: WEBHOOK_SECRET,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await webhook.send(event);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers["X-FR4M3-Signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(headers["X-FR4M3-Event"]).toBe("video.processing.completed");
  });

  it("deduplicates per channel so a webhook retry never sends a duplicate SMTP email", async () => {
    const eventId = generateId();
    const logger = createLogger({
      service: "api",
      environment: "test",
      sink: { write: () => undefined },
    });

    const smtpSend = vi.fn().mockResolvedValue(undefined);
    let failWebhook = true;
    const webhookSend = vi.fn().mockImplementation(async () => {
      if (failWebhook) throw new Error("webhook timeout");
    });

    const { dispatcher } = createNotificationsModule({
      db: dbHandle.db,
      logger,
      channels: [
        { name: "smtp", send: smtpSend },
        { name: "webhook", send: webhookSend },
      ],
    });

    const event: VideoFinishedNotification = {
      eventId,
      eventType: "video.processing.completed",
      videoId: generateId(),
      ownerId: generateId(),
      ownerEmail: "owner@fr4m3.test",
      title: "Networks",
      status: "published",
      version: 1,
      renditions: ["360", "720"],
      occurredAt: new Date().toISOString(),
      traceId: generateId(),
    };

    // Attempt 1: SMTP succeeds & recorded; webhook fails & throws.
    await expect(dispatcher.dispatch(event)).rejects.toThrow("webhook timeout");
    expect(smtpSend).toHaveBeenCalledTimes(1);
    expect(webhookSend).toHaveBeenCalledTimes(1);

    // Attempt 2: SMTP is skipped (already recorded!), webhook retries and succeeds!
    failWebhook = false;
    const second = await dispatcher.dispatch(event);
    expect(smtpSend).toHaveBeenCalledTimes(1);
    expect(webhookSend).toHaveBeenCalledTimes(2);
    expect(second.skippedChannels).toEqual(["smtp"]);
    expect(second.sentChannels).toEqual(["webhook"]);

    await dbHandle.db
      .delete(schema.processedEvents)
      .where(eq(schema.processedEvents.eventId, eventId));
  });

  it("verifies HMAC signature on inbound POST /api/v1/webhooks/processing and enqueues notification", async () => {
    const logger = createLogger({
      service: "api",
      environment: "test",
      sink: { write: () => undefined },
    });

    const { app } = await createApiApp({
      logger,
      db: dbHandle.db,
      readiness: { check: async () => ({ postgres: "ok" }) },
      auth: {
        accessSecret: "test-access-secret-at-least-32-chars-long",
        accessTokenTtlSeconds: 900,
        refreshTokenTtlSeconds: 3600,
        cookieSecure: false,
        allowedOrigins: ["http://localhost:3000"],
        passwordHasherOptions: { memoryCost: 4096, timeCost: 2, parallelism: 1 },
      },
      notifications: {
        channels: [],
        webhookSecret: WEBHOOK_SECRET,
      },
    });

    const ownerId = generateId();
    const videoId = generateId();
    await dbHandle.db.insert(schema.users).values({
      id: ownerId,
      email: `notif-${RUN_ID}-hook@fr4m3.test`,
      passwordHash: "not-used",
      role: "uploader",
    });
    await dbHandle.db.insert(schema.videos).values({
      id: videoId,
      ownerId,
      title: "Webhook Demo",
      visibility: "private",
      status: "processing",
      sourceObjectKey: `originals/${videoId}/1/source`,
    });

    const payload = {
      eventId: generateId(),
      videoId,
      status: "published",
      version: 1,
      durationSeconds: 120,
      renditions: ["360", "720"],
      occurredAt: new Date().toISOString(),
    };
    const rawBody = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));

    // Bad signature -> 401
    const bad = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/processing",
      headers: {
        "x-fr4m3-timestamp": ts,
        "x-fr4m3-signature": "sha256=" + "0".repeat(64),
      },
      payload,
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe("INVALID_WEBHOOK_SIGNATURE");

    // Valid signature -> 202 + updates video + inserts outbox row
    const sig = signWebhookPayload(ts, rawBody, WEBHOOK_SECRET);
    const ok = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/processing",
      headers: {
        "x-fr4m3-timestamp": ts,
        "x-fr4m3-signature": sig,
      },
      payload,
    });
    expect(ok.statusCode).toBe(202);

    const [vid] = await dbHandle.db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId));
    expect(vid?.status).toBe("published");

    const outboxRows = await dbHandle.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.aggregateId, videoId));
    expect(outboxRows.some((r) => r.eventType === "video.processing.completed")).toBe(true);

    await app.close();
  });
});
