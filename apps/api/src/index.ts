import { loadApiConfig } from "@fr4m3/config";
import { createDatabase } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createApiApp } from "./app.js";

const config = loadApiConfig();
const logger = createLogger({
  service: "api",
  environment: config.NODE_ENV,
  level: config.LOG_LEVEL,
});

const database = createDatabase(config.DATABASE_URL);

const app = createApiApp({
  logger,
  readiness: {
    async check() {
      try {
        await database.ping();
        return { postgres: "ok" };
      } catch (err) {
        logger.warn("postgres readiness check failed", { error: err });
        return { postgres: "unavailable" };
      }
    },
  },
});

const server = app.listen(config.PORT, () => {
  logger.info("api server listening", { port: config.PORT });
});

async function shutdown(signal: string): Promise<void> {
  logger.info("shutdown signal received", { signal });
  server.close(async () => {
    await database.close();
    logger.info("shutdown complete");
    process.exit(0);
  });
  setTimeout(() => {
    logger.error("forced shutdown after grace timeout");
    process.exit(1);
  }, 10_000).unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
