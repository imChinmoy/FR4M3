import { loadTranscoderConfig } from "@fr4m3/config";
import { createDatabase } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";

const config = loadTranscoderConfig();
const logger = createLogger({
  service: "transcoder",
  environment: config.NODE_ENV,
  level: config.LOG_LEVEL,
});

const database = createDatabase(config.DATABASE_URL, { maxConnections: 4 });
const abortController = new AbortController();

async function start(): Promise<void> {
  await database.ping();
  logger.info("transcoder worker initialized", {
    concurrency: config.WORKER_CONCURRENCY,
    leaseSeconds: config.WORKER_LEASE_SECONDS,
    hlsSegmentSeconds: config.HLS_SEGMENT_SECONDS,
  });
  logger.info("waiting for Milestone 2 RabbitMQ consumer and FFmpeg adapter wiring");
}

async function shutdown(signal: string): Promise<void> {
  logger.info("shutdown signal received", { signal });
  abortController.abort();
  await database.close();
  logger.info("shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

start().catch(async (err) => {
  logger.error("transcoder failed to start", { error: err });
  await database.close();
  process.exit(1);
});
