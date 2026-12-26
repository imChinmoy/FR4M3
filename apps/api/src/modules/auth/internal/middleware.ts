import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from "fastify";
import { AppError, type UserRole } from "@fr4m3/contracts";
import { ACCESS_COOKIE_NAME, assertAllowedOrigin } from "./cookies.js";
import type { AccessTokenClaims, TokenManager } from "./tokens.js";

function extractAccessToken(request: FastifyRequest): string | undefined {
  const cookieToken = request.cookies?.[ACCESS_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.length > 0) {
    return cookieToken;
  }

  const header = request.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim();
    if (token.length > 0) return token;
  }

  return undefined;
}

export function createAuthMiddleware(
  tokens: TokenManager,
  allowedOrigins: readonly string[],
) {
  const requireAuth: preHandlerHookHandler = async (
    request: FastifyRequest,
    _reply: FastifyReply,
  ) => {
    const raw = extractAccessToken(request);
    if (!raw) {
      throw new AppError("AUTH_REQUIRED", "Authentication required.");
    }
    const claims: AccessTokenClaims = await tokens.verifyAccessToken(raw);
    request.user = claims;
  };

  function requireRole(...allowedRoles: UserRole[]): preHandlerHookHandler {
    return async (request: FastifyRequest, _reply: FastifyReply) => {
      if (!request.user) {
        throw new AppError("AUTH_REQUIRED", "Authentication required.");
      }
      if (!allowedRoles.includes(request.user.role)) {
        throw new AppError("FORBIDDEN", "You do not have permission to perform this action.");
      }
    };
  }

  const requireOriginCheck: preHandlerHookHandler = async (
    request: FastifyRequest,
    _reply: FastifyReply,
  ) => {
    assertAllowedOrigin(request, allowedOrigins);
  };

  return { requireAuth, requireRole, requireOriginCheck };
}
