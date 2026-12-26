import { createHash, randomBytes } from "node:crypto";
import { jwtVerify, SignJWT, errors as joseErrors } from "jose";
import { AppError, userRoleSchema, type UserRole } from "@fr4m3/contracts";

const ACCESS_ISSUER = "fr4m3-api";
const ACCESS_AUDIENCE = "fr4m3-client";

export interface AccessTokenClaims {
  id: string;
  email: string;
  role: UserRole;
}

export interface TokenManagerOptions {
  accessSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  now?: () => Date;
}

export interface TokenManager {
  signAccessToken(user: AccessTokenClaims): Promise<string>;
  verifyAccessToken(token: string): Promise<AccessTokenClaims>;
  generateRefreshToken(): { raw: string; hash: string; expiresAt: Date };
  hashRefreshToken(raw: string): string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
}

export function createTokenManager(options: TokenManagerOptions): TokenManager {
  const secretKey = new TextEncoder().encode(options.accessSecret);
  const nowFn = options.now ?? (() => new Date());

  function hashRefreshToken(raw: string): string {
    return createHash("sha256").update(raw).digest("hex");
  }

  return {
    accessTokenTtlSeconds: options.accessTokenTtlSeconds,
    refreshTokenTtlSeconds: options.refreshTokenTtlSeconds,

    async signAccessToken(user: AccessTokenClaims): Promise<string> {
      const nowSec = Math.floor(nowFn().getTime() / 1000);
      return new SignJWT({
        email: user.email,
        role: user.role,
        typ: "access",
      })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(user.id)
        .setIssuer(ACCESS_ISSUER)
        .setAudience(ACCESS_AUDIENCE)
        .setIssuedAt(nowSec)
        .setExpirationTime(nowSec + options.accessTokenTtlSeconds)
        .sign(secretKey);
    },

    async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
      try {
        const { payload } = await jwtVerify(token, secretKey, {
          algorithms: ["HS256"],
          issuer: ACCESS_ISSUER,
          audience: ACCESS_AUDIENCE,
          currentDate: nowFn(),
        });

        const parsedRole = userRoleSchema.safeParse(payload.role);
        if (
          payload.typ !== "access" ||
          typeof payload.sub !== "string" ||
          typeof payload.email !== "string" ||
          !parsedRole.success
        ) {
          throw new AppError("AUTH_TOKEN_INVALID", "Invalid access token claims.");
        }

        return {
          id: payload.sub,
          email: payload.email,
          role: parsedRole.data,
        };
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (err instanceof joseErrors.JWTExpired) {
          throw new AppError("AUTH_TOKEN_EXPIRED", "Access token has expired.");
        }
        throw new AppError("AUTH_TOKEN_INVALID", "Invalid access token.");
      }
    },

    generateRefreshToken() {
      const raw = randomBytes(32).toString("base64url");
      const hash = hashRefreshToken(raw);
      const expiresAt = new Date(nowFn().getTime() + options.refreshTokenTtlSeconds * 1000);
      return { raw, hash, expiresAt };
    },

    hashRefreshToken,
  };
}
