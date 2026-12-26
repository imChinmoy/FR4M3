import { z } from "zod";

export const errorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "EMAIL_ALREADY_EXISTS",
  "AUTH_REQUIRED",
  "AUTH_INVALID_CREDENTIALS",
  "AUTH_TOKEN_INVALID",
  "AUTH_TOKEN_EXPIRED",
  "AUTH_TOKEN_REUSED",
  "FORBIDDEN",
  "USER_NOT_FOUND",
  "VIDEO_NOT_FOUND",
  "UPLOAD_NOT_FOUND",
  "UPLOAD_EXPIRED",
  "UPLOAD_ALREADY_ACTIVE",
  "UPLOAD_TOO_LARGE",
  "UPLOAD_PART_MISMATCH",
  "UPLOAD_PROVIDER_MISMATCH",
  "IDEMPOTENCY_KEY_CONFLICT",
  "INVALID_STATE_TRANSITION",
  "INVALID_WEBHOOK_SIGNATURE",
  "UNSUPPORTED_MEDIA",
  "VIDEO_NOT_READY",
  "PLAYBACK_TOKEN_INVALID",
  "RATE_LIMITED",
  "DEPENDENCY_UNAVAILABLE",
  "INTERNAL_ERROR",
]);

export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const apiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    traceId: z.string().uuid(),
    details: z.record(z.unknown()).optional(),
  }),
});

export type ApiErrorEnvelope = z.infer<typeof apiErrorEnvelopeSchema>;

const ERROR_STATUS_MAP: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  EMAIL_ALREADY_EXISTS: 409,
  AUTH_REQUIRED: 401,
  AUTH_INVALID_CREDENTIALS: 401,
  AUTH_TOKEN_INVALID: 401,
  AUTH_TOKEN_EXPIRED: 401,
  AUTH_TOKEN_REUSED: 401,
  FORBIDDEN: 403,
  USER_NOT_FOUND: 404,
  VIDEO_NOT_FOUND: 404,
  UPLOAD_NOT_FOUND: 404,
  UPLOAD_EXPIRED: 409,
  UPLOAD_ALREADY_ACTIVE: 409,
  UPLOAD_TOO_LARGE: 413,
  UPLOAD_PART_MISMATCH: 409,
  UPLOAD_PROVIDER_MISMATCH: 400,
  IDEMPOTENCY_KEY_CONFLICT: 409,
  INVALID_STATE_TRANSITION: 409,
  INVALID_WEBHOOK_SIGNATURE: 401,
  UNSUPPORTED_MEDIA: 415,
  VIDEO_NOT_READY: 409,
  PLAYBACK_TOKEN_INVALID: 401,
  RATE_LIMITED: 429,
  DEPENDENCY_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { statusCode?: number; details?: Record<string, unknown>; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.statusCode = options?.statusCode ?? ERROR_STATUS_MAP[code];
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }

  toEnvelope(traceId: string): ApiErrorEnvelope {
    return {
      error: {
        code: this.code,
        message: this.message,
        traceId,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}
