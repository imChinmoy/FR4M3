import type { FastifyPluginAsync } from "fastify";
import { AppError, uuidSchema } from "@fr4m3/contracts";
import { and, desc, eq, schema, type Database } from "@fr4m3/db";
import type { AuthModule } from "../auth/index.js";

export interface ProcessingModuleOptions {
  db: Database;
  auth: AuthModule;
}

/**
 * Durable processing status API (`GET /api/v1/videos/:videoId/processing`).
 * Reads authoritative state from PostgreSQL (never relies solely on ephemeral pub/sub).
 */
export function createProcessingModule(options: ProcessingModuleOptions): {
  plugin: FastifyPluginAsync;
} {
  const { db, auth } = options;

  const plugin: FastifyPluginAsync = async (app) => {
    app.addHook("preHandler", auth.requireAuth);

    app.get("/:videoId/processing", async (request, reply) => {
      const { videoId } = request.params as { videoId: string };
      const parsedId = uuidSchema.parse(videoId);
      const user = request.user!;

      const [video] = await db
        .select()
        .from(schema.videos)
        .where(eq(schema.videos.id, parsedId))
        .limit(1);

      if (
        !video ||
        video.status === "deleted" ||
        (video.visibility === "private" && user.role !== "admin" && video.ownerId !== user.id)
      ) {
        throw new AppError("VIDEO_NOT_FOUND", "Video not found.");
      }

      const jobs = await db
        .select({
          id: schema.jobs.id,
          type: schema.jobs.type,
          rendition: schema.jobs.rendition,
          version: schema.jobs.version,
          status: schema.jobs.status,
          attempts: schema.jobs.attempts,
          maxAttempts: schema.jobs.maxAttempts,
          errorCode: schema.jobs.errorCode,
          errorMessage: schema.jobs.errorMessage,
          startedAt: schema.jobs.startedAt,
          finishedAt: schema.jobs.finishedAt,
          updatedAt: schema.jobs.updatedAt,
        })
        .from(schema.jobs)
        .where(eq(schema.jobs.videoId, parsedId))
        .orderBy(desc(schema.jobs.createdAt));

      const renditions = await db
        .select({
          rendition: schema.videoRenditions.rendition,
          version: schema.videoRenditions.version,
          width: schema.videoRenditions.width,
          height: schema.videoRenditions.height,
          bitrateKbps: schema.videoRenditions.bitrateKbps,
          segmentCount: schema.videoRenditions.segmentCount,
          sizeBytes: schema.videoRenditions.sizeBytes,
          status: schema.videoRenditions.status,
        })
        .from(schema.videoRenditions)
        .where(
          and(
            eq(schema.videoRenditions.videoId, parsedId),
            eq(schema.videoRenditions.status, "ready"),
          ),
        );

      return reply.status(200).send({
        videoId: video.id,
        videoStatus: video.status,
        publishedVersion: video.publishedVersion,
        durationSeconds: video.durationSeconds,
        jobs: jobs.map((j) => ({
          ...j,
          startedAt: j.startedAt?.toISOString() ?? null,
          finishedAt: j.finishedAt?.toISOString() ?? null,
          updatedAt: j.updatedAt.toISOString(),
        })),
        renditions: renditions.map((r) => ({
          ...r,
          sizeBytes: r.sizeBytes.toString(),
        })),
      });
    });
  };

  return { plugin };
}
