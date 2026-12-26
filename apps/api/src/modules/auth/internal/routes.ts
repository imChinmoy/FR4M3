import type { FastifyPluginAsync } from "fastify";
import { AppError, loginRequestSchema, registerRequestSchema } from "@fr4m3/contracts";
import type { RateLimiter } from "../../../shared/rate-limiter.js";
import type { AuthService } from "./auth-service.js";
import {
  clearAuthCookies,
  REFRESH_COOKIE_NAME,
  setAuthCookies,
  type CookieConfig,
} from "./cookies.js";
import type { createAuthMiddleware } from "./middleware.js";

export interface AuthRoutesDeps {
  service: AuthService;
  cookieConfig: CookieConfig;
  rateLimiter: RateLimiter;
  middleware: ReturnType<typeof createAuthMiddleware>;
  limits: {
    loginPerWindow: number;
    registerPerWindow: number;
    refreshPerWindow: number;
    windowSeconds: number;
  };
}

export function createAuthRoutes(deps: AuthRoutesDeps): FastifyPluginAsync {
  const { service, cookieConfig, rateLimiter, middleware, limits } = deps;

  async function enforceLimit(
    scope: string,
    key: string,
    max: number,
    reply: import("fastify").FastifyReply,
  ): Promise<void> {
    const result = await rateLimiter.consume(`${scope}:${key}`, max, limits.windowSeconds);
    if (!result.allowed) {
      reply.header("retry-after", String(result.retryAfterSeconds));
      throw new AppError("RATE_LIMITED", "Too many requests. Please try again later.");
    }
  }

  const plugin: FastifyPluginAsync = async (app) => {
    app.post("/register", async (request, reply) => {
      await enforceLimit("auth:register", request.ip, limits.registerPerWindow, reply);

      const input = registerRequestSchema.parse(request.body);
      const session = await service.register(input);
      setAuthCookies(reply, cookieConfig, session);

      request.appLog.info("user registered", { userId: session.user.id, role: session.user.role });
      return reply.status(201).send({ user: session.user });
    });

    app.post("/login", async (request, reply) => {
      const input = loginRequestSchema.parse(request.body);
      await enforceLimit("auth:login", `${request.ip}:${input.email}`, limits.loginPerWindow, reply);

      const session = await service.login(input);
      setAuthCookies(reply, cookieConfig, session);

      request.appLog.info("user logged in", { userId: session.user.id });
      return reply.status(200).send({ user: session.user });
    });

    app.post(
      "/refresh",
      { preHandler: [middleware.requireOriginCheck] },
      async (request, reply) => {
        await enforceLimit("auth:refresh", request.ip, limits.refreshPerWindow, reply);

        const rawRefreshToken = request.cookies?.[REFRESH_COOKIE_NAME];
        try {
          const session = await service.refresh(rawRefreshToken);
          setAuthCookies(reply, cookieConfig, session);
          return reply.status(200).send({ user: session.user });
        } catch (err) {
          clearAuthCookies(reply, cookieConfig);
          throw err;
        }
      },
    );

    app.post(
      "/logout",
      { preHandler: [middleware.requireOriginCheck] },
      async (request, reply) => {
        const rawRefreshToken = request.cookies?.[REFRESH_COOKIE_NAME];
        await service.logout(rawRefreshToken);
        clearAuthCookies(reply, cookieConfig);
        return reply.status(204).send();
      },
    );

    app.get("/me", { preHandler: [middleware.requireAuth] }, async (request, reply) => {
      const userId = request.user!.id;
      const user = await service.getCurrentUser(userId);
      return reply.status(200).send({ user });
    });
  };

  return plugin;
}
