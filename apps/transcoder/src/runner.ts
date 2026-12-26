import type { TranscodeJobPayload } from "@fr4m3/contracts";
import type { Logger } from "@fr4m3/logger";

/**
 * Port seam for media processing (Milestone 2):
 * Production adapter runs `ffprobe` + single multi-output `ffmpeg` (argument array, no shell).
 * Test adapter injects deterministic fake outputs without invoking FFmpeg.
 */
export interface MediaProcessor {
  process(job: TranscodeJobPayload, signal: AbortSignal): Promise<void>;
}

export interface JobOutcome {
  status: "succeeded" | "retry" | "failed";
  errorCode?: string;
  errorMessage?: string;
}

export class PermanentMediaError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PermanentMediaError";
    this.code = code;
  }
}

/**
 * Deep execution boundary classifying errors into retry vs terminal failure
 * before Milestone 2 wires RabbitMQ consumer + PostgreSQL lease renewal.
 */
export async function executeTranscodeJob(
  job: TranscodeJobPayload,
  processor: MediaProcessor,
  logger: Logger,
  signal: AbortSignal,
): Promise<JobOutcome> {
  const jobLog = logger.child({ jobId: job.jobId, videoId: job.videoId, traceId: job.traceId });
  jobLog.info("transcode job started", { rendition: job.rendition, version: job.version });

  try {
    await processor.process(job, signal);
    jobLog.info("transcode job completed");
    return { status: "succeeded" };
  } catch (err) {
    if (err instanceof PermanentMediaError) {
      jobLog.warn("transcode job permanently failed", { errorCode: err.code });
      return { status: "failed", errorCode: err.code, errorMessage: err.message };
    }
    jobLog.warn("transcode job failed transiently; eligible for retry", { error: err });
    return {
      status: "retry",
      errorCode: "TRANSIENT_PROCESSING_ERROR",
      errorMessage: err instanceof Error ? err.message : "Unknown transient error",
    };
  }
}
