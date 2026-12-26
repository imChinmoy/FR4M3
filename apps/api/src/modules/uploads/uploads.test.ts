import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateId } from "@fr4m3/contracts";
import { createDatabase, eq, like, schema, type DatabaseHandle } from "@fr4m3/db";
import { createLogger } from "@fr4m3/logger";
import { createApiApp } from "../../app.js";
import type {
  MediaStorageProvider,
  MultipartUploadProvider,
} from "../../shared/storage/index.js";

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
    const first = raw.split(";")[0];
    if (!first) continue;
    const idx = first.indexOf("=");
    if (idx === -1) continue;
    map[first.slice(0, idx).trim()] = first.slice(idx + 1).trim();
  }
  return map;
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, v]) => v.length > 0)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function makeInMemoryS3Provider(): MultipartUploadProvider & { abortedKeys: string[] } {
  const abortedKeys: string[] = [];
  return {
    name: "s3",
    strategy: "multipart",
    abortedKeys,
    async initiateUpload(input) {
      const totalParts = Math.ceil(input.expectedSizeBytes / input.partSizeBytes);
      const count = Math.min(totalParts, input.initialPartCount);
      return {
        strategy: "multipart",
        storageUploadId: `mp-${generateId()}`,
        objectKey: input.objectKey,
        totalParts,
        partSizeBytes: input.partSizeBytes,
        parts: Array.from({ length: count }, (_, i) => ({
          partNumber: i + 1,
          url: `https://minio.local/${input.objectKey}?part=${i + 1}&X-Amz-Signature=secret`,
        })),
      };
    },
    async presignParts({ objectKey, partNumbers }) {
      return partNumbers.map((partNumber) => ({
        partNumber,
        url: `https://minio.local/${objectKey}?part=${partNumber}&X-Amz-Signature=secret`,
      }));
    },
    async listUploadedParts() {
      return [{ partNumber: 1, etag: '"etag-1"', sizeBytes: 1024 }];
    },
    async completeUpload({ objectKey }) {
      return { objectKey, sizeBytes: 2048, etag: '"final-etag"' };
    },
    async abortUpload({ objectKey }) {
      abortedKeys.push(objectKey);
    },
    async verifyAsset({ objectKey }) {
      return { objectKey, sizeBytes: 2048, etag: '"final-etag"' };
    },
  };
}

function makeInMemoryCloudinaryProvider(): MediaStorageProvider {
  return {
    name: "cloudinary",
    strategy: "direct_signed",
    async initiateUpload(input) {
      const publicId = `fr4m3/${input.objectKey}`;
      return {
        strategy: "direct_signed",
        storageUploadId: publicId,
        objectKey: publicId,
        uploadUrl: "https://api.cloudinary.com/v1_1/demo/video/upload",
        fields: {
          api_key: "demo-key",
          public_id: publicId,
          signature: "a".repeat(40),
          timestamp: "1700000000",
          type: "authenticated",
        },
      };
    },
    async completeUpload({ objectKey }) {
      return { objectKey, sizeBytes: 4096, contentType: "video/mp4", etag: '"cld-etag"' };
    },
    async abortUpload() {},
    async verifyAsset({ objectKey }) {
      return { objectKey, sizeBytes: 4096, contentType: "video/mp4" };
    },
  };
}

describe("admin, videos, and uploads (end-to-end against PostgreSQL)", () => {
  let dbHandle: DatabaseHandle;

  beforeAll(async () => {
    dbHandle = createDatabase(DATABASE_URL, { maxConnections: 6 });
    await dbHandle.ping();
  });

  afterAll(async () => {
    const testUsers = await dbHandle.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(like(schema.users.email, `m1b-${RUN_ID}-%@fr4m3.test`));

    for (const u of testUsers) {
      const userVideos = await dbHandle.db
        .select({ id: schema.videos.id })
        .from(schema.videos)
        .where(eq(schema.videos.ownerId, u.id));
      for (const v of userVideos) {
        await dbHandle.db.delete(schema.outbox).where(eq(schema.outbox.aggregateId, v.id));
      }
      await dbHandle.db.delete(schema.videos).where(eq(schema.videos.ownerId, u.id));
      await dbHandle.db.delete(schema.auditLogs).where(eq(schema.auditLogs.actorId, u.id));
    }
    await dbHandle.db
      .delete(schema.users)
      .where(like(schema.users.email, `m1b-${RUN_ID}-%@fr4m3.test`));
    await dbHandle.close();
  });

  async function buildApp(storage: MediaStorageProvider, admissionCapMbPerHour = 4096) {
    const logLines: string[] = [];
    const logger = createLogger({
      service: "api",
      environment: "test",
      sink: { write: (line) => logLines.push(line) },
    });

    const { app } = await createApiApp({
      logger,
      db: dbHandle.db,
      storage,
      uploads: {
        maxUploadSizeBytes: 100 * 1024 * 1024,
        partSizeBytes: 5 * 1024 * 1024,
        uploadExpiryHours: 24,
        presignTtlSeconds: 900,
        admissionCapMbPerHour,
      },
      readiness: { check: async () => ({ postgres: "ok" }) },
      auth: {
        accessSecret: ACCESS_SECRET,
        accessTokenTtlSeconds: 900,
        refreshTokenTtlSeconds: 3600,
        cookieSecure: false,
        allowedOrigins: [ORIGIN],
        passwordHasherOptions: { memoryCost: 4096, timeCost: 2, parallelism: 1 },
      },
    });

    return { app, logLines };
  }

  async function registerUser(app: Awaited<ReturnType<typeof buildApp>>["app"], label: string) {
    const email = `m1b-${RUN_ID}-${label}@fr4m3.test`;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password: "strong-password-123" },
    });
    expect(res.statusCode).toBe(201);
    const cookies = extractCookies(res.headers["set-cookie"]);
    return {
      userId: res.json().user.id as string,
      email,
      cookies,
    };
  }

  it("promotes viewer to uploader via audited admin route, manages video CRUD & visibility, and completes S3 multipart upload with transactional outbox", async () => {
    const storage = makeInMemoryS3Provider();
    const { app, logLines } = await buildApp(storage);

    const admin = await registerUser(app, "admin");
    await dbHandle.db
      .update(schema.users)
      .set({ role: "admin" })
      .where(eq(schema.users.id, admin.userId));
    const adminRefresh = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(admin.cookies), origin: ORIGIN },
    });
    const adminCookies = extractCookies(adminRefresh.headers["set-cookie"]);

    const faculty = await registerUser(app, "faculty");
    const viewer = await registerUser(app, "viewer");

    // Viewer cannot create a video.
    const blockedCreate = await app.inject({
      method: "POST",
      url: "/api/v1/videos",
      headers: { cookie: cookieHeader(faculty.cookies) },
      payload: { title: "Lecture 1", visibility: "private", consentConfirmed: true },
    });
    expect(blockedCreate.statusCode).toBe(403);

    // Admin promotes faculty to uploader (audited).
    const promote = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/users/${faculty.userId}`,
      headers: { cookie: cookieHeader(adminCookies) },
      payload: { role: "uploader" },
    });
    expect(promote.statusCode).toBe(200);
    expect(promote.json().user.role).toBe("uploader");

    const auditRows = await dbHandle.db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.targetId, faculty.userId));
    expect(auditRows.some((a) => a.action === "user.role_updated")).toBe(true);

    // Refresh faculty session so new role claim is issued.
    const facRefresh = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(faculty.cookies), origin: ORIGIN },
    });
    const facultyCookies = extractCookies(facRefresh.headers["set-cookie"]);

    // Faculty creates a private video.
    const createVid = await app.inject({
      method: "POST",
      url: "/api/v1/videos",
      headers: { cookie: cookieHeader(facultyCookies) },
      payload: { title: "Distributed Systems 101", visibility: "private", consentConfirmed: true },
    });
    expect(createVid.statusCode).toBe(201);
    const videoId = createVid.json().video.id as string;

    // Another viewer cannot see private video (returns 404 to avoid leaking existence).
    const hidden = await app.inject({
      method: "GET",
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: cookieHeader(viewer.cookies) },
    });
    expect(hidden.statusCode).toBe(404);

    // Start multipart upload session (12 MiB / 5 MiB parts = 3 total parts).
    const startUpload = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads`,
      headers: { cookie: cookieHeader(facultyCookies) },
      payload: { expectedSizeBytes: 12 * 1024 * 1024, contentType: "video/mp4", initialPartCount: 2 },
    });
    expect(startUpload.statusCode).toBe(201);
    const uploadBody = startUpload.json();
    expect(uploadBody.provider).toBe("s3");
    expect(uploadBody.strategy).toBe("multipart");
    expect(uploadBody.totalParts).toBe(3);
    expect(uploadBody.parts).toHaveLength(2);
    const uploadId = uploadBody.uploadId as string;

    // Second active upload on same video is blocked.
    const dupUpload = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads`,
      headers: { cookie: cookieHeader(facultyCookies) },
      payload: { expectedSizeBytes: 1024, contentType: "video/mp4" },
    });
    expect(dupUpload.statusCode).toBe(409);
    expect(dupUpload.json().error.code).toBe("UPLOAD_ALREADY_ACTIVE");

    // Batch presign remaining part 3.
    const presign = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads/${uploadId}/parts/presign`,
      headers: { cookie: cookieHeader(facultyCookies) },
      payload: { partNumbers: [3] },
    });
    expect(presign.statusCode).toBe(200);
    expect(presign.json().parts[0].partNumber).toBe(3);

    // Reconcile uploaded parts (transitions initiated -> uploading).
    const reconcile = await app.inject({
      method: "GET",
      url: `/api/v1/videos/${videoId}/uploads/${uploadId}`,
      headers: { cookie: cookieHeader(facultyCookies) },
    });
    expect(reconcile.statusCode).toBe(200);
    expect(reconcile.json().status).toBe("uploading");
    expect(reconcile.json().uploadedParts).toHaveLength(1);

    // Complete upload with Idempotency-Key.
    const completePayload = {
      strategy: "multipart",
      parts: [
        { partNumber: 1, etag: '"e1"' },
        { partNumber: 2, etag: '"e2"' },
        { partNumber: 3, etag: '"e3"' },
      ],
    };
    const complete1 = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads/${uploadId}/complete`,
      headers: {
        cookie: cookieHeader(facultyCookies),
        "idempotency-key": "idem-complete-1",
      },
      payload: completePayload,
    });
    expect(complete1.statusCode).toBe(200);
    expect(complete1.json().videoStatus).toBe("processing");
    const jobId = complete1.json().jobId as string;

    // Repeating with the same Idempotency-Key returns the identical response without new jobs.
    const complete2 = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads/${uploadId}/complete`,
      headers: {
        cookie: cookieHeader(facultyCookies),
        "idempotency-key": "idem-complete-1",
      },
      payload: completePayload,
    });
    expect(complete2.statusCode).toBe(200);
    expect(complete2.json().jobId).toBe(jobId);

    // Reusing Idempotency-Key with a DIFFERENT payload fails with 409.
    const conflict = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads/${uploadId}/complete`,
      headers: {
        cookie: cookieHeader(facultyCookies),
        "idempotency-key": "idem-complete-1",
      },
      payload: { strategy: "multipart", parts: [{ partNumber: 1, etag: '"different"' }] },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // Verify transactional outbox committed exactly 1 job and 1 outbox row.
    const jobs = await dbHandle.db.select().from(schema.jobs).where(eq(schema.jobs.videoId, videoId));
    const outboxRows = await dbHandle.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.aggregateId, videoId));
    expect(jobs).toHaveLength(1);
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0]?.eventType).toBe("video.transcode.requested");

    // Presigned URL signatures never appear in logs.
    expect(logLines.join("")).not.toContain("X-Amz-Signature");

    await app.close();
  });

  it("runs the exact same uploads pipeline with Cloudinary direct_signed provider (SOLID OCP/LSP/DIP)", async () => {
    const { app } = await buildApp(makeInMemoryCloudinaryProvider());
    const uploader = await registerUser(app, "cld-user");
    await dbHandle.db
      .update(schema.users)
      .set({ role: "uploader" })
      .where(eq(schema.users.id, uploader.userId));
    const ref = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(uploader.cookies), origin: ORIGIN },
    });
    const cookies = extractCookies(ref.headers["set-cookie"]);

    const vid = await app.inject({
      method: "POST",
      url: "/api/v1/videos",
      headers: { cookie: cookieHeader(cookies) },
      payload: { title: "Cloudinary Test", visibility: "public", consentConfirmed: true },
    });
    const videoId = vid.json().video.id as string;

    const start = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads`,
      headers: { cookie: cookieHeader(cookies) },
      payload: { expectedSizeBytes: 4096, contentType: "video/mp4" },
    });
    expect(start.statusCode).toBe(201);
    expect(start.json().provider).toBe("cloudinary");
    expect(start.json().strategy).toBe("direct_signed");
    expect(start.json().fields.signature).toMatch(/^[0-9a-f]{40}$/);
    const uploadId = start.json().uploadId as string;

    // Multipart-only endpoint rejects cleanly on direct_signed provider.
    const noPresign = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads/${uploadId}/parts/presign`,
      headers: { cookie: cookieHeader(cookies) },
      payload: { partNumbers: [1] },
    });
    expect(noPresign.statusCode).toBe(400);
    expect(noPresign.json().error.code).toBe("UPLOAD_PROVIDER_MISMATCH");

    // Complete upload with direct_signed payload -> job + outbox committed.
    const complete = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads/${uploadId}/complete`,
      headers: { cookie: cookieHeader(cookies) },
      payload: { strategy: "direct_signed" },
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json().videoStatus).toBe("processing");

    const jobs = await dbHandle.db.select().from(schema.jobs).where(eq(schema.jobs.videoId, videoId));
    expect(jobs).toHaveLength(1);

    await app.close();
  });

  it("enforces weighted Token Bucket upload admission control", async () => {
    const { app } = await buildApp(makeInMemoryS3Provider(), 10); // 10 MiB/hr cap
    const uploader = await registerUser(app, "quota");
    await dbHandle.db
      .update(schema.users)
      .set({ role: "uploader" })
      .where(eq(schema.users.id, uploader.userId));
    const ref = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: cookieHeader(uploader.cookies), origin: ORIGIN },
    });
    const cookies = extractCookies(ref.headers["set-cookie"]);

    const vid = await app.inject({
      method: "POST",
      url: "/api/v1/videos",
      headers: { cookie: cookieHeader(cookies) },
      payload: { title: "Huge", visibility: "private", consentConfirmed: true },
    });
    const videoId = vid.json().video.id as string;

    // 12 MiB exceeds 10 MiB weighted bucket capacity -> 429 RATE_LIMITED.
    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/videos/${videoId}/uploads`,
      headers: { cookie: cookieHeader(cookies) },
      payload: { expectedSizeBytes: 12 * 1024 * 1024, contentType: "video/mp4" },
    });
    expect(denied.statusCode).toBe(429);
    expect(denied.json().error.code).toBe("RATE_LIMITED");

    await app.close();
  });
});
