import {
  AppError,
  generateId,
  type AuthUserDto,
  type LoginRequest,
  type RegisterRequest,
} from "@fr4m3/contracts";
import { and, eq, isNull, schema, type Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import type { PasswordHasher } from "./password.js";
import type { TokenManager } from "./tokens.js";

export interface AuthSessionResult {
  user: AuthUserDto;
  accessToken: string;
  refreshToken: string;
}

export interface AuthServiceDeps {
  db: Database;
  hasher: PasswordHasher;
  tokens: TokenManager;
  logger: Logger;
  now?: () => Date;
}

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const direct = (err as { code?: unknown }).code;
  if (direct === "23505") return true;
  const cause = (err as { cause?: unknown }).cause;
  if (typeof cause === "object" && cause !== null) {
    return (cause as { code?: unknown }).code === "23505";
  }
  return false;
}

function toUserDto(row: {
  id: string;
  email: string;
  role: AuthUserDto["role"];
  createdAt: Date;
}): AuthUserDto {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createAuthService(deps: AuthServiceDeps) {
  const { db, hasher, tokens, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());

  async function issueSession(
    user: { id: string; email: string; role: AuthUserDto["role"]; createdAt: Date },
    familyId: string,
    executor: Pick<Database, "insert">,
  ): Promise<AuthSessionResult> {
    const refresh = tokens.generateRefreshToken();
    await executor.insert(schema.refreshTokens).values({
      id: generateId(),
      userId: user.id,
      tokenHash: refresh.hash,
      familyId,
      expiresAt: refresh.expiresAt,
    });

    const accessToken = await tokens.signAccessToken({
      id: user.id,
      email: user.email,
      role: user.role,
    });

    return {
      user: toUserDto(user),
      accessToken,
      refreshToken: refresh.raw,
    };
  }

  return {
    async register(input: RegisterRequest): Promise<AuthSessionResult> {
      const email = input.email.trim().toLowerCase();
      const passwordHash = await hasher.hash(input.password);
      const userId = generateId();
      const familyId = generateId();

      try {
        return await db.transaction(async (tx) => {
          // Registration always creates a `viewer`; `uploader` is admin-granted in v1.
          const [created] = await tx
            .insert(schema.users)
            .values({
              id: userId,
              email,
              passwordHash,
              role: "viewer",
            })
            .returning({
              id: schema.users.id,
              email: schema.users.email,
              role: schema.users.role,
              createdAt: schema.users.createdAt,
            });

          if (!created) {
            throw new AppError("INTERNAL_ERROR", "Failed to create user record.");
          }

          return issueSession(created, familyId, tx);
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError("EMAIL_ALREADY_EXISTS", "An account with this email already exists.");
        }
        throw err;
      }
    },

    async login(input: LoginRequest): Promise<AuthSessionResult> {
      const email = input.email.trim().toLowerCase();
      const [user] = await db
        .select({
          id: schema.users.id,
          email: schema.users.email,
          role: schema.users.role,
          passwordHash: schema.users.passwordHash,
          createdAt: schema.users.createdAt,
        })
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);

      if (!user) {
        await hasher.verifyDummy(input.password);
        throw new AppError("AUTH_INVALID_CREDENTIALS", "Invalid email or password.");
      }

      const valid = await hasher.verify(user.passwordHash, input.password);
      if (!valid) {
        throw new AppError("AUTH_INVALID_CREDENTIALS", "Invalid email or password.");
      }

      const familyId = generateId();
      return issueSession(user, familyId, db);
    },

    async refresh(rawRefreshToken: string | undefined): Promise<AuthSessionResult> {
      if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
        throw new AppError("AUTH_TOKEN_INVALID", "Refresh token is missing.");
      }

      const tokenHash = tokens.hashRefreshToken(rawRefreshToken);
      const now = nowFn();

      // Return discriminated errors from inside the transaction so revocations commit instead of rolling back.
      const outcome = await db.transaction(
        async (
          tx,
        ): Promise<
          | { ok: true; session: AuthSessionResult }
          | { ok: false; code: "AUTH_TOKEN_INVALID" | "AUTH_TOKEN_EXPIRED" | "AUTH_TOKEN_REUSED"; userId?: string; familyId?: string }
        > => {
          const [row] = await tx
            .select({
              id: schema.refreshTokens.id,
              userId: schema.refreshTokens.userId,
              familyId: schema.refreshTokens.familyId,
              expiresAt: schema.refreshTokens.expiresAt,
              revokedAt: schema.refreshTokens.revokedAt,
              email: schema.users.email,
              role: schema.users.role,
              userCreatedAt: schema.users.createdAt,
            })
            .from(schema.refreshTokens)
            .innerJoin(schema.users, eq(schema.users.id, schema.refreshTokens.userId))
            .where(eq(schema.refreshTokens.tokenHash, tokenHash))
            .limit(1);

          if (!row) {
            return { ok: false, code: "AUTH_TOKEN_INVALID" };
          }

          if (row.revokedAt !== null) {
            // Token reuse detected: revoke the entire rotation family and commit.
            await tx
              .update(schema.refreshTokens)
              .set({ revokedAt: now })
              .where(
                and(
                  eq(schema.refreshTokens.familyId, row.familyId),
                  isNull(schema.refreshTokens.revokedAt),
                ),
              );
            return {
              ok: false,
              code: "AUTH_TOKEN_REUSED",
              userId: row.userId,
              familyId: row.familyId,
            };
          }

          if (row.expiresAt <= now) {
            await tx
              .update(schema.refreshTokens)
              .set({ revokedAt: now })
              .where(eq(schema.refreshTokens.id, row.id));
            return { ok: false, code: "AUTH_TOKEN_EXPIRED" };
          }

          // Atomic conditional rotation prevents concurrent double-refresh races.
          const revoked = await tx
            .update(schema.refreshTokens)
            .set({ revokedAt: now })
            .where(
              and(eq(schema.refreshTokens.id, row.id), isNull(schema.refreshTokens.revokedAt)),
            )
            .returning({ id: schema.refreshTokens.id });

          if (revoked.length === 0) {
            await tx
              .update(schema.refreshTokens)
              .set({ revokedAt: now })
              .where(
                and(
                  eq(schema.refreshTokens.familyId, row.familyId),
                  isNull(schema.refreshTokens.revokedAt),
                ),
              );
            return {
              ok: false,
              code: "AUTH_TOKEN_REUSED",
              userId: row.userId,
              familyId: row.familyId,
            };
          }

          const session = await issueSession(
            {
              id: row.userId,
              email: row.email,
              role: row.role,
              createdAt: row.userCreatedAt,
            },
            row.familyId,
            tx,
          );

          return { ok: true, session };
        },
      );

      if (!outcome.ok) {
        if (outcome.code === "AUTH_TOKEN_REUSED") {
          logger.warn("refresh token reuse detected; family revoked", {
            userId: outcome.userId,
            familyId: outcome.familyId,
            errorCode: "AUTH_TOKEN_REUSED",
          });
          throw new AppError(
            "AUTH_TOKEN_REUSED",
            "Refresh token has already been used. Session family revoked.",
          );
        }
        if (outcome.code === "AUTH_TOKEN_EXPIRED") {
          throw new AppError("AUTH_TOKEN_EXPIRED", "Refresh token has expired.");
        }
        throw new AppError("AUTH_TOKEN_INVALID", "Invalid refresh token.");
      }

      return outcome.session;
    },

    async logout(rawRefreshToken: string | undefined): Promise<void> {
      if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
        return;
      }

      const tokenHash = tokens.hashRefreshToken(rawRefreshToken);
      const now = nowFn();

      const [existing] = await db
        .select({ familyId: schema.refreshTokens.familyId })
        .from(schema.refreshTokens)
        .where(eq(schema.refreshTokens.tokenHash, tokenHash))
        .limit(1);

      if (!existing) {
        return;
      }

      await db
        .update(schema.refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(schema.refreshTokens.familyId, existing.familyId),
            isNull(schema.refreshTokens.revokedAt),
          ),
        );
    },

    async getCurrentUser(userId: string): Promise<AuthUserDto> {
      const [user] = await db
        .select({
          id: schema.users.id,
          email: schema.users.email,
          role: schema.users.role,
          createdAt: schema.users.createdAt,
        })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);

      if (!user) {
        throw new AppError("AUTH_TOKEN_INVALID", "Account no longer exists.");
      }

      return toUserDto(user);
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
