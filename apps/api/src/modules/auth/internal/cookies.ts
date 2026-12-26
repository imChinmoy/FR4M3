import type { CookieSerializeOptions } from "@fastify/cookie";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "@fr4m3/contracts";

export const ACCESS_COOKIE_NAME = "fr4m3_access";
export const REFRESH_COOKIE_NAME = "fr4m3_refresh";

export interface CookieConfig {
  secure: boolean;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  allowedOrigins: readonly string[];
}

function baseCookieOptions(secure: boolean, path: string, maxAge: number): CookieSerializeOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path,
    maxAge,
  };
}

export function setAuthCookies(
  reply: FastifyReply,
  config: CookieConfig,
  tokens: { accessToken: string; refreshToken: string },
): void {
  reply.setCookie(
    ACCESS_COOKIE_NAME,
    tokens.accessToken,
    baseCookieOptions(config.secure, "/", config.accessTokenTtlSeconds),
  );
  // Scope refresh cookie strictly to /api/v1/auth so it never travels on media/API calls.
  reply.setCookie(
    REFRESH_COOKIE_NAME,
    tokens.refreshToken,
    baseCookieOptions(config.secure, "/api/v1/auth", config.refreshTokenTtlSeconds),
  );
}

export function clearAuthCookies(reply: FastifyReply, config: CookieConfig): void {
  reply.clearCookie(ACCESS_COOKIE_NAME, baseCookieOptions(config.secure, "/", 0));
  reply.clearCookie(REFRESH_COOKIE_NAME, baseCookieOptions(config.secure, "/api/v1/auth", 0));
}

/**
 * CSRF protection for cookie-authenticated unsafe requests.
 * Rejects mismatched Origin headers or cross-site Sec-Fetch-Site requests.
 */
export function assertAllowedOrigin(
  request: FastifyRequest,
  allowedOrigins: readonly string[],
): void {
  const origin = request.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    if (!allowedOrigins.includes(origin)) {
      throw new AppError("FORBIDDEN", "Cross-origin request rejected.");
    }
    return;
  }

  const fetchSite = request.headers["sec-fetch-site"];
  if (fetchSite === "cross-site") {
    throw new AppError("FORBIDDEN", "Cross-site request rejected.");
  }
}
