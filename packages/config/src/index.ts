import { z } from "zod";

const nodeEnvSchema = z.enum(["development", "test", "production"]).default("development");
const logLevelSchema = z.enum(["debug", "info", "warn", "error"]).default("info");

const baseSchema = z.object({
  NODE_ENV: nodeEnvSchema,
  LOG_LEVEL: logLevelSchema,
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  RABBITMQ_URL: z.string().url(),
  S3_ENDPOINT: z.string().url(),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
});

const apiSchema = baseSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  JWT_ACCESS_SECRET: z.string().min(16),
  PLAYBACK_TOKEN_SECRET: z.string().min(16),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(2_592_000).default(604_800),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:3000,http://localhost:3001")
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  CDN_BASE_URL: z.string().url(),
  KAFKA_BROKERS: z.string().min(1).optional(),
  MAX_UPLOAD_SIZE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(2 * 1024 * 1024 * 1024),
  UPLOAD_PART_SIZE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 1024 * 1024),
  UPLOAD_EXPIRY_HOURS: z.coerce.number().int().positive().default(24),
});

const transcoderSchema = baseSchema.extend({
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  WORKER_LEASE_SECONDS: z.coerce.number().int().min(30).max(900).default(120),
  WORKER_LEASE_RENEW_SECONDS: z.coerce.number().int().min(10).max(300).default(30),
  WORKER_TEMP_DIR: z.string().min(1).default("/tmp/fr4m3-transcoder"),
  HLS_SEGMENT_SECONDS: z.coerce.number().int().min(2).max(15).default(6),
});

export type ApiConfig = Readonly<z.infer<typeof apiSchema>>;
export type TranscoderConfig = Readonly<z.infer<typeof transcoderSchema>>;

function parseOrThrow<T>(
  service: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  env: Record<string, string | undefined>,
): Readonly<T> {
  const result = schema.safeParse(env);
  if (!result.success) {
    const keys = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    // Never include raw env values in error messages to prevent secret leakage.
    throw new Error(`Invalid ${service} configuration:\n  - ${keys.join("\n  - ")}`);
  }
  return Object.freeze(result.data);
}

export function loadApiConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  return parseOrThrow("api", apiSchema, env);
}

export function loadTranscoderConfig(
  env: Record<string, string | undefined> = process.env,
): TranscoderConfig {
  return parseOrThrow("transcoder", transcoderSchema, env);
}
