import { describe, expect, it } from "vitest";
import { createLogger } from "./index.js";

describe("@fr4m3/logger", () => {
  it("writes structured JSON with child bindings and level filtering", () => {
    const lines: string[] = [];
    const logger = createLogger({
      service: "api",
      environment: "test",
      level: "info",
      sink: { write: (line) => lines.push(line) },
    });

    logger.debug("should be filtered");
    logger.child({ traceId: "t-1", jobId: "j-1" }).info("job started", { videoId: "v-1" });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(parsed.service).toBe("api");
    expect(parsed.traceId).toBe("t-1");
    expect(parsed.jobId).toBe("j-1");
    expect(parsed.videoId).toBe("v-1");
    expect(parsed.message).toBe("job started");
  });

  it("redacts sensitive fields and presigned URL query strings", () => {
    const lines: string[] = [];
    const logger = createLogger({
      service: "api",
      environment: "test",
      sink: { write: (line) => lines.push(line) },
    });

    logger.warn("upload failed", {
      password: "secret-password",
      refreshToken: "raw-token",
      uploadUrl: "https://storage.local/part?X-Amz-Signature=deadbeef&foo=bar",
    });

    const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(parsed.password).toBe("[REDACTED]");
    expect(parsed.refreshToken).toBe("[REDACTED]");
    expect(parsed.uploadUrl).toBe("https://storage.local/part?[REDACTED]");
  });
});
