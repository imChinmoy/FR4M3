import { describe, expect, it } from "vitest";
import { loadApiConfig, loadTranscoderConfig } from "./index.js";

const validBase = {
  DATABASE_URL: "postgres://fr4m3:fr4m3@localhost:5432/fr4m3",
  REDIS_URL: "redis://localhost:6379",
  RABBITMQ_URL: "amqp://guest:guest@localhost:5672",
  S3_ENDPOINT: "http://localhost:9000",
  S3_BUCKET: "fr4m3",
  S3_ACCESS_KEY_ID: "minioadmin",
  S3_SECRET_ACCESS_KEY: "minioadmin",
};

describe("@fr4m3/config", () => {
  it("loads and applies defaults for API config", () => {
    const cfg = loadApiConfig({
      ...validBase,
      JWT_ACCESS_SECRET: "super-secret-jwt-value-123",
      PLAYBACK_TOKEN_SECRET: "super-secret-playback-123",
      CDN_BASE_URL: "http://localhost:8080",
    });

    expect(cfg.PORT).toBe(3000);
    expect(cfg.NODE_ENV).toBe("development");
    expect(cfg.UPLOAD_PART_SIZE_BYTES).toBe(10 * 1024 * 1024);
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it("rejects invalid config without leaking secret values", () => {
    const leaky = "too-short";
    expect(() =>
      loadApiConfig({
        ...validBase,
        JWT_ACCESS_SECRET: leaky,
        PLAYBACK_TOKEN_SECRET: "super-secret-playback-123",
        CDN_BASE_URL: "http://localhost:8080",
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
    expect(() =>
      loadApiConfig({
        ...validBase,
        JWT_ACCESS_SECRET: leaky,
        PLAYBACK_TOKEN_SECRET: "super-secret-playback-123",
        CDN_BASE_URL: "http://localhost:8080",
      }),
    ).not.toThrow(new RegExp(leaky));
  });

  it("loads transcoder config defaults", () => {
    const cfg = loadTranscoderConfig(validBase);
    expect(cfg.WORKER_CONCURRENCY).toBe(1);
    expect(cfg.HLS_SEGMENT_SECONDS).toBe(6);
    expect(cfg.STORAGE_PROVIDER).toBe("s3");
  });

  it("supports Cloudinary storage provider without requiring S3 variables", () => {
    const cfg = loadApiConfig({
      DATABASE_URL: validBase.DATABASE_URL,
      REDIS_URL: validBase.REDIS_URL,
      RABBITMQ_URL: validBase.RABBITMQ_URL,
      STORAGE_PROVIDER: "cloudinary",
      CLOUDINARY_CLOUD_NAME: "demo-cloud",
      CLOUDINARY_API_KEY: "1234567890",
      CLOUDINARY_API_SECRET: "super-secret-cloudinary-key",
      JWT_ACCESS_SECRET: "super-secret-jwt-value-123",
      PLAYBACK_TOKEN_SECRET: "super-secret-playback-123",
      CDN_BASE_URL: "https://res.cloudinary.com/demo-cloud",
    });

    expect(cfg.STORAGE_PROVIDER).toBe("cloudinary");
    expect(cfg.CLOUDINARY_FOLDER).toBe("fr4m3");
  });
});
