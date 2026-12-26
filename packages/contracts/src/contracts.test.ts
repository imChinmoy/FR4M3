import { describe, expect, it } from "vitest";
import {
  AppError,
  canTransitionJobStatus,
  canTransitionVideoStatus,
  generateId,
  uuidSchema,
} from "./index.js";

describe("@fr4m3/contracts", () => {
  it("generates valid, time-ordered UUIDv7 identifiers", () => {
    const earlier = generateId(1_700_000_000_000);
    const later = generateId(1_700_000_005_000);

    expect(uuidSchema.safeParse(earlier).success).toBe(true);
    expect(uuidSchema.safeParse(later).success).toBe(true);
    expect(earlier[14]).toBe("7");
    expect(later > earlier).toBe(true);
  });

  it("enforces valid video state transitions", () => {
    expect(canTransitionVideoStatus("uploading", "processing")).toBe(true);
    expect(canTransitionVideoStatus("processing", "published")).toBe(true);
    expect(canTransitionVideoStatus("published", "deleting")).toBe(true);
    expect(canTransitionVideoStatus("deleting", "deleted")).toBe(true);

    expect(canTransitionVideoStatus("uploading", "published")).toBe(false);
    expect(canTransitionVideoStatus("deleted", "published")).toBe(false);
  });

  it("enforces valid job state transitions", () => {
    expect(canTransitionJobStatus("queued", "running")).toBe(true);
    expect(canTransitionJobStatus("running", "succeeded")).toBe(true);
    expect(canTransitionJobStatus("running", "retrying")).toBe(true);
    expect(canTransitionJobStatus("retrying", "queued")).toBe(true);
    expect(canTransitionJobStatus("failed", "queued")).toBe(true);

    expect(canTransitionJobStatus("succeeded", "running")).toBe(false);
    expect(canTransitionJobStatus("queued", "succeeded")).toBe(false);
  });

  it("serializes AppError into the standard error envelope", () => {
    const traceId = generateId();
    const err = new AppError("UPLOAD_TOO_LARGE", "Exceeds limit.", {
      details: { maxBytes: 100 },
    });

    expect(err.statusCode).toBe(413);
    expect(err.toEnvelope(traceId)).toEqual({
      error: {
        code: "UPLOAD_TOO_LARGE",
        message: "Exceeds limit.",
        traceId,
        details: { maxBytes: 100 },
      },
    });
  });
});
