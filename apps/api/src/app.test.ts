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

describe("FR4M3 Fastify API app", () => {
  it("reports liveness with x-trace-id header", async () => {
    const { logger } = makeLogger();
    const { app } = await createApiApp({
      logger,
      readiness: { check: async () => ({ postgres: "ok" }) },
    });

    const res = await app.inject({ method: "GET", url: "/health/live" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    expect(res.headers["x-trace-id"]).toMatch(/^[0-9a-f-]{36}$/);
    await app.close();
  });

  it("reports 503 readiness when a required dependency is unavailable", async () => {
    const { logger } = makeLogger();
    const { app } = await createApiApp({
      logger,
      readiness: { check: async () => ({ postgres: "unavailable" }) },
    });

    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json().status).toBe("degraded");
    expect(res.json().checks.postgres).toBe("unavailable");
    await app.close();
  });

  it("returns the standard error envelope on unknown routes", async () => {
    const { logger } = makeLogger();
    const { app } = await createApiApp({
      logger,
      readiness: { check: async () => ({ postgres: "ok" }) },
    });

    const res = await app.inject({ method: "GET", url: "/api/v1/does-not-exist" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(res.json().error.traceId).toBe(res.headers["x-trace-id"]);
    await app.close();
  });
});
