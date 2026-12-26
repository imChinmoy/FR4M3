import { createHash } from "node:crypto";
import { AppError } from "@fr4m3/contracts";
import { and, eq, schema, type Database } from "@fr4m3/db";

export interface IdempotentResult<T> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

export function hashIdempotencyPayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload ?? {})).digest("hex");
}

/**
 * Checks PostgreSQL `idempotency_keys` for an existing response.
 * Rejects key reuse with a different request payload (409 IDEMPOTENCY_KEY_CONFLICT).
 */
export async function lookupIdempotentResponse<T>(
  db: Database,
  params: {
    userId: string;
    route: string;
    idempotencyKey: string;
    requestHash: string;
    now?: Date;
  },
): Promise<IdempotentResult<T> | null> {
  const now = params.now ?? new Date();
  const [existing] = await db
    .select()
    .from(schema.idempotencyKeys)
    .where(
      and(
        eq(schema.idempotencyKeys.userId, params.userId),
        eq(schema.idempotencyKeys.route, params.route),
        eq(schema.idempotencyKeys.idempotencyKey, params.idempotencyKey),
      ),
    )
    .limit(1);

  if (!existing || existing.expiresAt <= now) {
    return null;
  }

  if (existing.requestHash !== params.requestHash) {
    throw new AppError(
      "IDEMPOTENCY_KEY_CONFLICT",
      "Idempotency-Key was already used with a different request payload.",
    );
  }

  return {
    statusCode: existing.responseStatus,
    body: existing.responseBody as T,
    replayed: true,
  };
}
