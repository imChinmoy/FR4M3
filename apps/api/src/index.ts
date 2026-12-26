import { loadApiConfig } from "@fr4m3/config";
import { createDatabase } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createApiApp } from "./app.js";
import { createMediaStorageProvider } from "./shared/storage/index.js";

const config = loadApiConfig();
const logger = createLogger({
  service: "api",
  environment: config.NODE_ENV,
  level: config.LOG_LEVEL,
});

const database = createDatabase(config.DATABASE_URL);
const storage = createMediaStorageProvider(config);

const { app } = await createApiApp({
  logger,
  db: database.db,
  storage,
  uploads: {
    maxUploadSizeBytes: config.MAX_UPLOAD_SIZE_BYTES,
    partSizeBytes: config.UPLOAD_PART_SIZE_BYTES,
    uploadExpiryHours: config.UPLOAD_EXPIRY_HOURS,
    presignTtlSeconds: config.UPLOAD_PRESIGN_TTL_SECONDS,
  },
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
  auth: {
    accessSecret: config.JWT_ACCESS_SECRET,
    accessTokenTtlSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: config.REFRESH_TOKEN_TTL_SECONDS,
    cookieSecure: config.COOKIE_SECURE ?? config.NODE_ENV === "production",
    allowedOrigins: config.CORS_ALLOWED_ORIGINS,
  },
});

async function shutdown(signal: string): Promise<void> {
  logger.info("shutdown signal received", { signal });
  const forceTimer = setTimeout(() => {
    logger.error("forced shutdown after grace timeout");
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  await app.close();
  await database.close();
  clearTimeout(forceTimer);
  logger.info("shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: config.PORT, host: "0.0.0.0" });
logger.info("api server listening", { port: config.PORT, storageProvider: storage.name });
