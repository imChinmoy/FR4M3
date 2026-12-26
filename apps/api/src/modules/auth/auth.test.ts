import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateId } from "@fr4m3/contracts";
import { createDatabase, eq, like, schema, type DatabaseHandle } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createApiApp } from "../../app.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://fr4m3:fr4m3@localhost:5432/fr4m3";
const ACCESS_SECRET = "test-access-secret-at-least-32-chars-long";
const ORIGIN = "http://localhost:3000";
const RUN_ID = generateId().slice(0, 8);

function extractCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const list =
    setCookieHeader === undefined
      ? []
      : Array.isArray(setCookieHeader)
        ? setCookieHeader
        : [setCookieHeader];
  const map: Record<string, string> = {};
  for (const raw of list) {
    const firstPart = raw.split(";")[0];
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx === -1) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const value = firstPart.slice(eqIdx + 1).trim();
    map[name] = value;
  }
  return map;
}

function rawSetCookies(setCookieHeader: string | string[] | undefined): string[] {
  if (setCookieHeader === undefined) return [];
  return Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, v]) => v.length > 0)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function testEmail(label: string): string {
  return `auth-${RUN_ID}-${label}@fr4m3.test`;
}

describe("auth module (end-to-end against PostgreSQL)", () => {
  let dbHandle: DatabaseHandle;

  beforeAll(async () => {
    dbHandle = createDatabase(DATABASE_URL, { maxConnections: 6 });
    await dbHandle.ping();
  });

  afterAll(async () => {
    await dbHandle.db
      .delete(schema.users)
      .where(like(schema.users.email, `auth-${RUN_ID}-%@fr4m3.test`));
    await dbHandle.close();
  });

  async function buildTestApp(options?: {
    now?: () => Date;
    loginPerWindow?: number;
  }) {
    const logLines: string[] = [];
    const logger = createLogger({
      service: "api",
      environment: "test",
      level: "info",
      sink: { write: (line) => logLines.push(line) },
    });

    const handle = await createApiApp({
      logger,
      db: dbHandle.db,
      readiness: { check: async () => ({ postgres: "ok" }) },
      auth: {
        accessSecret: ACCESS_SECRET,
        accessTokenTtlSeconds: 900,
        refreshTokenTtlSeconds: 3600,
        cookieSecure: false,
        allowedOrigins: [ORIGIN],
        passwordHasherOptions: { memoryCost: 4096, timeCost: 2, parallelism: 1 },
        rateLimits: {
          loginPerWindow: options?.loginPerWindow ?? 50,
          registerPerWindow: 50,
          refreshPerWindow: 50,
          windowSeconds: 60,
        },
        ...(options?.now !== undefined ? { now: options.now } : {}),
      },
    });

    return { ...handle, logLines };
  }

  it("registers a viewer, normalizes email, hashes tokens, and sets scoped HttpOnly cookies", async () => {
    const { app, logLines } = await buildTestApp();
    const email = `  ${testEmail("reg").toUpperCase()}  `;
    const password = "correct-horse-battery-staple";

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password, role: "admin" }, // attempted role escalation must be ignored
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user.email).toBe(testEmail("reg"));
    expect(body.user.role).toBe("viewer");
    expect(body.user.passwordHash).toBeUndefined();
    expect(body.accessToken).toBeUndefined();
    expect(body.refreshToken).toBeUndefined();

    const setCookies = rawSetCookies(res.headers["set-cookie"]);
    const accessCookie = setCookies.find((c) => c.startsWith("fr4m3_access="));
    const refreshCookie = setCookies.find((c) => c.startsWith("fr4m3_refresh="));
    expect(accessCookie).toContain("HttpOnly");
    expect(accessCookie).toContain("SameSite=Lax");
    expect(accessCookie).toContain("Path=/");
    expect(refreshCookie).toContain("HttpOnly");
    expect(refreshCookie).toContain("Path=/api/v1/auth");

    const cookies = extractCookies(res.headers["set-cookie"]);
    const rawRefresh = cookies.fr4m3_refresh ?? "";
    const storedTokens = await dbHandle.db
      .select()
      .from(schema.refreshTokens)
      .where(eq(schema.refreshTokens.userId, body.user.id));

    expect(storedTokens).toHaveLength(1);
    expect(storedTokens[0]?.tokenHash).not.toBe(rawRefresh);
    expect(storedTokens[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    // Verify secrets never appear in logs.
    const joinedLogs = logLines.join("");
    expect(joinedLogs).not.toContain(password);
    expect(joinedLogs).not.toContain(rawRefresh);
    expect(joinedLogs).not.toContain(cookies.fr4m3_access ?? "NEVER");

    await app.close();
  });

  it("rejects duplicate emails and weak/invalid payloads", async () => {
    const { app } = await buildTestApp();
    const email = testEmail("dup");

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password: "strong-password-123" },
    });
    expect(first.statusCode).toBe(201);

    const dup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: email.toUpperCase(), password: "strong-password-123" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("EMAIL_ALREADY_EXISTS");

    const weak = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: testEmail("weak"), password: "short" },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe("VALIDATION_ERROR");

    await app.close();
  });

  it("handles login errors generically and authenticates /me via cookie or Bearer header", async () => {
    const { app } = await buildTestApp();
    const email = testEmail("login");
    const password = "valid-password-999";

    await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password },
    });

    const wrongPw = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password: "wrong-password" },
    });
    expect(wrongPw.statusCode).toBe(401);
    expect(wrongPw.json().error.code).toBe("AUTH_INVALID_CREDENTIALS");

    const unknownEmail = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: testEmail("missing"), password: "any-password" },
    });
    expect(unknownEmail.statusCode).toBe(401);
    expect(unknownEmail.json().error.code).toBe("AUTH_INVALID_CREDENTIALS");

    const ok = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password },
    });
    expect(ok.statusCode).toBe(200);
    const cookies = extractCookies(ok.headers["set-cookie"]);

    // Cookie auth
    const meCookie = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(meCookie.statusCode).toBe(200);
    expect(meCookie.json().user.email).toBe(email);

    // Bearer auth
    const meBearer = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${cookies.fr4m3_access}` },
    });
    expect(meBearer.statusCode).toBe(200);
    expect(meBearer.json().user.email).toBe(email);

    // Missing token
    const noAuth = await app.inject({ method: "GET", url: "/api/v1/auth/me" });
    expect(noAuth.statusCode).toBe(401);
    expect(noAuth.json().error.code).toBe("AUTH_REQUIRED");

    // Wrong token typ claim
    const wrongTyp = await new SignJWT({ email, role: "viewer", typ: "playback" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(ok.json().user.id)
      .setIssuer("fr4m3-api")
      .setAudience("fr4m3-client")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(ACCESS_SECRET));

    const badTypRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${wrongTyp}` },
    });
    expect(badTypRes.statusCode).toBe(401);
    expect(badTypRes.json().error.code).toBe("AUTH_TOKEN_INVALID");

    await app.close();
  });

  it("distinguishes expired access tokens from invalid ones", async () => {
    let currentTime = new Date("2026-12-26T12:00:00Z");
    const { app } = await buildTestApp({ now: () => currentTime });

    const reg = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: testEmail("exp"), password: "strong-password-123" },
    });
    const cookies = extractCookies(reg.headers["set-cookie"]);

    // Advance past 15-minute access TTL.
    currentTime = new Date("2026-12-26T12:20:00Z");
    const expiredAccess = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(expiredAccess.statusCode).toBe(401);
    expect(expiredAccess.json().error.code).toBe("AUTH_TOKEN_EXPIRED");

    // Advance past 1-hour refresh TTL.
    currentTime = new Date("2026-12-26T14:00:00Z");
    const expiredRefresh = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(cookies), origin: ORIGIN },
    });
    expect(expiredRefresh.statusCode).toBe(401);
    expect(expiredRefresh.json().error.code).toBe("AUTH_TOKEN_EXPIRED");

    await app.close();
  });

  it("rotates refresh tokens, reflects updated DB roles, and revokes the entire family on reuse", async () => {
    const { app, logLines } = await buildTestApp();
    const email = testEmail("rotate");

    const reg = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password: "strong-password-123" },
    });
    const userId = reg.json().user.id as string;
    const initialCookies = extractCookies(reg.headers["set-cookie"]);

    // Promote user to uploader in DB; next refresh must pick up new role.
    await dbHandle.db
      .update(schema.users)
      .set({ role: "uploader" })
      .where(eq(schema.users.id, userId));

    const refreshed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(initialCookies), origin: ORIGIN },
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().user.role).toBe("uploader");
    const rotatedCookies = extractCookies(refreshed.headers["set-cookie"]);
    expect(rotatedCookies.fr4m3_refresh).not.toBe(initialCookies.fr4m3_refresh);

    // Replay the already-rotated token -> reuse detection revokes entire family!
    const reuse = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(initialCookies), origin: ORIGIN },
    });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error.code).toBe("AUTH_TOKEN_REUSED");

    // The legitimate latest token in the same family must now also fail!
    const latestAfterRevoke = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(rotatedCookies), origin: ORIGIN },
    });
    expect(latestAfterRevoke.statusCode).toBe(401);
    expect(latestAfterRevoke.json().error.code).toBe("AUTH_TOKEN_REUSED");

    // Security log captured AUTH_TOKEN_REUSED without raw token values.
    const joined = logLines.join("");
    expect(joined).toContain("AUTH_TOKEN_REUSED");
    expect(joined).not.toContain(initialCookies.fr4m3_refresh ?? "NEVER");

    await app.close();
  });

  it("handles concurrent double-refresh races cleanly", async () => {
    const { app } = await buildTestApp();
    const reg = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: testEmail("race"), password: "strong-password-123" },
    });
    const cookies = extractCookies(reg.headers["set-cookie"]);

    const [a, b] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: cookieHeader(cookies), origin: ORIGIN },
      }),
      app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: cookieHeader(cookies), origin: ORIGIN },
      }),
    ]);

    const statuses = [a.statusCode, b.statusCode].sort();
    expect(statuses).toEqual([200, 401]);
    const failed = a.statusCode === 401 ? a : b;
    expect(failed.json().error.code).toBe("AUTH_TOKEN_REUSED");

    await app.close();
  });

  it("logs out idempotently, revokes the token family, and enforces RBAC and CSRF origin checks", async () => {
    const { app, auth } = await buildTestApp();
    expect(auth).toBeDefined();

    // Mount a protected uploader-only test route using the auth module guards.
    app.get(
      "/test/uploader-only",
      { preHandler: [auth!.requireAuth, auth!.requireRole("uploader", "admin")] },
      async (_request, reply) => reply.send({ ok: true }),
    );
    await app.ready();

    const reg = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: testEmail("rbac"), password: "strong-password-123" },
    });
    const cookies = extractCookies(reg.headers["set-cookie"]);

    // Viewer blocked from uploader route.
    const forbidden = await app.inject({
      method: "GET",
      url: "/test/uploader-only",
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe("FORBIDDEN");

    // Cross-origin CSRF rejected on refresh and logout.
    const csrfRefresh = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(cookies), origin: "https://evil.example" },
    });
    expect(csrfRefresh.statusCode).toBe(403);

    const csrfLogout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie: cookieHeader(cookies), origin: "https://evil.example" },
    });
    expect(csrfLogout.statusCode).toBe(403);

    // Valid logout succeeds and revokes refresh family.
    const logout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie: cookieHeader(cookies), origin: ORIGIN },
    });
    expect(logout.statusCode).toBe(204);

    // Idempotent logout with no cookie.
    const logoutAgain = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { origin: ORIGIN },
    });
    expect(logoutAgain.statusCode).toBe(204);

    // Refresh after logout fails.
    const afterLogout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(cookies), origin: ORIGIN },
    });
    expect(afterLogout.statusCode).toBe(401);

    await app.close();
  });

  it("rate-limits repeated login attempts", async () => {
    const { app } = await buildTestApp({ loginPerWindow: 2 });
    const email = testEmail("rl");

    const r1 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password: "wrong-password" },
    });
    const r2 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password: "wrong-password" },
    });
    const r3 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email, password: "wrong-password" },
    });

    expect(r1.statusCode).toBe(401);
    expect(r2.statusCode).toBe(401);
    expect(r3.statusCode).toBe(429);
    expect(r3.json().error.code).toBe("RATE_LIMITED");
    expect(r3.headers["retry-after"]).toBeDefined();

    await app.close();
  });
});
