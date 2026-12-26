import request from "supertest";
import { describe, expect, it } from "vitest";
import { createLogger } from "@fr4m3/logger";
import { createApiApp } from "./app.js";

function makeLogger() {
  const lines: string[] = [];
  const logger = createLogger({
    service: "api",
    environment: "test",
    sink: { write: (line) => lines.push(line) },
  });
  return { logger, lines };
}

describe("FR4M3 API app", () => {
  it("reports liveness with x-trace-id header", async () => {
    const { logger } = makeLogger();
    const app = createApiApp({
      logger,
      readiness: { check: async () => ({ postgres: "ok" }) },
    });

    const res = await request(app).get("/health/live");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["x-trace-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reports 503 readiness when a required dependency is unavailable", async () => {
    const { logger } = makeLogger();
    const app = createApiApp({
      logger,
      readiness: { check: async () => ({ postgres: "unavailable" }) },
    });

    const res = await request(app).get("/health/ready");
    expect(res.status).toBe(503);
    expect(res.body.status).toBe("degraded");
    expect(res.body.checks.postgres).toBe("unavailable");
  });

  it("returns the standard error envelope on unknown routes", async () => {
    const { logger } = makeLogger();
    const app = createApiApp({
      logger,
      readiness: { check: async () => ({ postgres: "ok" }) },
    });

    const res = await request(app).get("/api/v1/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.traceId).toBe(res.headers["x-trace-id"]);
  });
});
