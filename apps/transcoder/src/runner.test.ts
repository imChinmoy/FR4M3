import { describe, expect, it } from "vitest";
import { generateId } from "@fr4m3/contracts";
import { createLogger } from "@fr4m3/logger";
import { executeTranscodeJob, PermanentMediaError } from "./runner.js";

function makeInput() {
  const lines: string[] = [];
  const logger = createLogger({
    service: "transcoder",
    environment: "test",
    sink: { write: (line) => lines.push(line) },
  });
  const job = {
    jobId: generateId(),
    videoId: generateId(),
    type: "transcode" as const,
    rendition: "all",
    version: 1,
    sourceObjectKey: "originals/v/1/source",
    traceId: generateId(),
  };
  return { logger, job };
}

describe("transcoder executeTranscodeJob", () => {
  it("returns succeeded when processor completes", async () => {
    const { logger, job } = makeInput();
    const outcome = await executeTranscodeJob(
      job,
      { process: async () => undefined },
      logger,
      new AbortController().signal,
    );
    expect(outcome).toEqual({ status: "succeeded" });
  });

  it("classifies permanent media errors as terminal failure", async () => {
    const { logger, job } = makeInput();
    const outcome = await executeTranscodeJob(
      job,
      {
        process: async () => {
          throw new PermanentMediaError("UNSUPPORTED_MEDIA", "Unsupported codec.");
        },
      },
      logger,
      new AbortController().signal,
    );
    expect(outcome.status).toBe("failed");
    expect(outcome.errorCode).toBe("UNSUPPORTED_MEDIA");
  });

  it("classifies unexpected errors as retryable", async () => {
    const { logger, job } = makeInput();
    const outcome = await executeTranscodeJob(
      job,
      {
        process: async () => {
          throw new Error("storage timeout");
        },
      },
      logger,
      new AbortController().signal,
    );
    expect(outcome.status).toBe("retry");
  });
});
