import { loadApiConfig } from "@fr4m3/config";
import { createDatabase } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createRabbitMqBroker, QUEUES } from "@fr4m3/messaging";
import { createApiApp } from "./app.js";
import {
  createSmtpNotifier,
  createWebhookNotifier,
  type NotificationChannel,
} from "./modules/notifications/index.js";
import { createOutboxRelay } from "./modules/outbox-relay/index.js";
import { createMediaStorageProvider } from "./shared/storage/index.js";

const config = loadApiConfig();
const logger = createLogger({
  service: "api",
  environment: config.NODE_ENV,
  level: config.LOG_LEVEL,
});

const database = createDatabase(config.DATABASE_URL);
const storage = createMediaStorageProvider(config);
const broker = await createRabbitMqBroker(config.RABBITMQ_URL, logger);
await broker.assertTopology();

const channels: NotificationChannel[] = [];
if (config.SMTP_HOST) {
  channels.push(
    createSmtpNotifier({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_SECURE,
      from: config.SMTP_FROM,
      ...(config.SMTP_USER !== undefined ? { user: config.SMTP_USER } : {}),
      ...(config.SMTP_PASS !== undefined ? { pass: config.SMTP_PASS } : {}),
    }),
  );
}
if (config.NOTIFICATION_WEBHOOK_URL) {
  channels.push(
    createWebhookNotifier({
      url: config.NOTIFICATION_WEBHOOK_URL,
      ...(config.NOTIFICATION_WEBHOOK_SECRET !== undefined
        ? { secret: config.NOTIFICATION_WEBHOOK_SECRET }
        : {}),
    }),
  );
}

const { app, notifications } = await createApiApp({
  logger,
  db: database.db,
  storage,
  uploads: {
    maxUploadSizeBytes: config.MAX_UPLOAD_SIZE_BYTES,
    partSizeBytes: config.UPLOAD_PART_SIZE_BYTES,
    uploadExpiryHours: config.UPLOAD_EXPIRY_HOURS,
    presignTtlSeconds: config.UPLOAD_PRESIGN_TTL_SECONDS,
  },
  notifications: {
    channels,
    ...(config.NOTIFICATION_WEBHOOK_SECRET !== undefined
      ? { webhookSecret: config.NOTIFICATION_WEBHOOK_SECRET }
      : {}),
  },
  readiness: {
    async check() {
      const checks: Record<string, "ok" | "unavailable"> = {
        postgres: "unavailable",
        rabbitmq: "unavailable",
      };
      try {
        await database.ping();
        checks.postgres = "ok";
      } catch (err) {
        logger.warn("postgres readiness check failed", { error: err });
      }
      checks.rabbitmq = (await broker.ping()) ? "ok" : "unavailable";
      return checks;
    },
  },
  auth: {
    accessSecret: config.JWT_ACCESS_SECRET,
    accessTokenTtlSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: config.REFRESH_TOKEN_TTL_SECONDS,
    cookieSecure: config.COOKIE_SECURE ?? config.NODE_ENV === "production",
    allowedOrigins: config.CORS_ALLOWED_ORIGINS,
  },
});

const outboxRelay = createOutboxRelay({
  db: database.db,
  publisher: broker,
  logger,
  pollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS,
});
outboxRelay.start();

const notifyConsumer = notifications
  ? await broker.consume(
      QUEUES.notify,
      { prefetch: 4, consumerTag: `api-notifier-${process.pid}` },
      notifications.handleQueueMessage,
    )
  : undefined;

async function shutdown(signal: string): Promise<void> {
  logger.info("shutdown signal received", { signal });
  const forceTimer = setTimeout(() => {
    logger.error("forced shutdown after grace timeout");
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  await outboxRelay.stop();
  await notifyConsumer?.cancel().catch(() => undefined);
  await app.close();
  await broker.close();
  await database.close();
  clearTimeout(forceTimer);
  logger.info("shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: config.PORT, host: "0.0.0.0" });
logger.info("api server listening", {
  port: config.PORT,
  storageProvider: storage.name,
  notificationChannels: channels.map((c) => c.name),
});
