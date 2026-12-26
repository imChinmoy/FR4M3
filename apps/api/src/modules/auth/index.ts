import type { FastifyPluginAsync, preHandlerHookHandler } from "fastify";
import type { UserRole } from "@fr4m3/contracts";
import type { Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import type { RateLimiter } from "../../shared/rate-limiter.js";
import { createAuthService } from "./internal/auth-service.js";
import type { CookieConfig } from "./internal/cookies.js";
import { createAuthMiddleware } from "./internal/middleware.js";
import { createPasswordHasher, type PasswordHasherOptions } from "./internal/password.js";
import { createAuthRoutes } from "./internal/routes.js";
import { createTokenManager, type AccessTokenClaims } from "./internal/tokens.js";

export type AuthUser = AccessTokenClaims;

export interface AuthModuleOptions {
  db: Database;
  logger: Logger;
  rateLimiter: RateLimiter;
  accessSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  cookieSecure: boolean;
  allowedOrigins: readonly string[];
  passwordHasherOptions?: PasswordHasherOptions;
  rateLimits?: {
    loginPerWindow?: number;
    registerPerWindow?: number;
    refreshPerWindow?: number;
    windowSeconds?: number;
  };
  now?: () => Date;
}

export interface AuthModule {
  plugin: FastifyPluginAsync;
  requireAuth: preHandlerHookHandler;
  requireRole: (...roles: UserRole[]) => preHandlerHookHandler;
  requireOriginCheck: preHandlerHookHandler;
}

/**
 * Deep auth module: exposes only its Fastify route plugin and route guards.
 * Hashing, JWT verification, cookie scoping, CSRF origin checks, refresh-token
 * rotation, and reuse detection all stay encapsulated under internal/.
 */
export function createAuthModule(options: AuthModuleOptions): AuthModule {
  const hasher = createPasswordHasher(options.passwordHasherOptions);
  const tokens = createTokenManager({
    accessSecret: options.accessSecret,
    accessTokenTtlSeconds: options.accessTokenTtlSeconds,
    refreshTokenTtlSeconds: options.refreshTokenTtlSeconds,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  const cookieConfig: CookieConfig = {
    secure: options.cookieSecure,
    accessTokenTtlSeconds: options.accessTokenTtlSeconds,
    refreshTokenTtlSeconds: options.refreshTokenTtlSeconds,
    allowedOrigins: options.allowedOrigins,
  };

  const service = createAuthService({
    db: options.db,
    hasher,
    tokens,
    logger: options.logger,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  const middleware = createAuthMiddleware(tokens, options.allowedOrigins);

  const plugin = createAuthRoutes({
    service,
    cookieConfig,
    rateLimiter: options.rateLimiter,
    middleware,
    limits: {
      loginPerWindow: options.rateLimits?.loginPerWindow ?? 10,
      registerPerWindow: options.rateLimits?.registerPerWindow ?? 10,
      refreshPerWindow: options.rateLimits?.refreshPerWindow ?? 30,
      windowSeconds: options.rateLimits?.windowSeconds ?? 60,
    },
  });

  return {
    plugin,
    requireAuth: middleware.requireAuth,
    requireRole: middleware.requireRole,
    requireOriginCheck: middleware.requireOriginCheck,
  };
}
