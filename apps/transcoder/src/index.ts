import { hostname } from "node:os";
import { loadTranscoderConfig } from "@fr4m3/config";
import { createDatabase } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createRabbitMqBroker, QUEUES } from "@fr4m3/messaging";
import { createConcurrencyLimiter } from "./concurrency.js";
import { createTranscoderHandler } from "./worker.js";

const config = loadTranscoderConfig();
const logger = createLogger({
  service: "transcoder",
  environment: config.NODE_ENV,
  level: config.LOG_LEVEL,
});

const database = createDatabase(config.DATABASE_URL, { maxConnections: 4 });
const broker = await createRabbitMqBroker(config.RABBITMQ_URL, logger);
const limiter = createConcurrencyLimiter(config.WORKER_CONCURRENCY);
const workerId = `${hostname()}-${process.pid}`;

await broker.assertTopology();
await database.ping();

const handler = createTranscoderHandler({
  db: database.db,
  logger,
  workerId,
  leaseSeconds: config.WORKER_LEASE_SECONDS,
  leaseRenewSeconds: config.WORKER_LEASE_RENEW_SECONDS,
  limiter,
  processor: {
    async process(job) {
      // Production FFmpeg + S3/Cloudinary download/upload pipeline hooks here via ffprobe-processor.ts.
      logger.info("transcoder stub processor executed", {
        jobId: job.jobId,
        videoId: job.videoId,
        sourceObjectKey: job.sourceObjectKey,
      });
    },
  },
});

const consumer = await broker.consume(
  QUEUES.transcode,
  { prefetch: config.WORKER_CONCURRENCY, consumerTag: `transcoder-${workerId}` },
  handler,
);

logger.info("transcoder worker consuming video.transcode", {
  workerId,
  concurrency: config.WORKER_CONCURRENCY,
  leaseSeconds: config.WORKER_LEASE_SECONDS,
});

async function shutdown(signal: string): Promise<void> {
  logger.info("shutdown signal received", { signal });
  await consumer.cancel().catch(() => undefined);
  await broker.close();
  await database.close();
  logger.info("shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
