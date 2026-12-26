import type { FastifyPluginAsync } from "fastify";
import {
  AppError,
  canTransitionVideoStatus,
  createVideoRequestSchema,
  generateId,
  listVideosQuerySchema,
  updateVideoRequestSchema,
  uuidSchema,
  type VideoDto,
} from "@fr4m3/contracts";
import { and, desc, eq, lt, or, schema, type Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import type { AuthModule, AuthUser } from "../auth/index.js";

export interface VideosModuleOptions {
  db: Database;
  auth: AuthModule;
  logger: Logger;
}

export interface VideosModule {
  plugin: FastifyPluginAsync;
}

function toVideoDto(row: typeof schema.videos.$inferSelect): VideoDto {
  return {
    id: row.id,
    ownerId: row.ownerId,
    title: row.title,
    description: row.description,
    visibility: row.visibility,
    status: row.status,
    durationSeconds: row.durationSeconds,
    publishedVersion: row.publishedVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function assertOwnerOrAdmin(video: typeof schema.videos.$inferSelect, user: AuthUser): void {
  if (user.role === "admin" || video.ownerId === user.id) return;
  throw new AppError("FORBIDDEN", "You do not have permission to modify this video.");
}

/**
 * Deep videos module:
 * Owns metadata CRUD, visibility enforcement, ownership/admin checks, and audited deletion start.
 */
export function createVideosModule(options: VideosModuleOptions): VideosModule {
  const { db, auth, logger } = options;

  const plugin: FastifyPluginAsync = async (app) => {
    app.addHook("preHandler", auth.requireAuth);

    app.post(
      "/",
      { preHandler: [auth.requireRole("uploader", "admin")] },
      async (request, reply) => {
        const input = createVideoRequestSchema.parse(request.body);
        const videoId = generateId();
        const ownerId = request.user!.id;
        // Object keys are always server-generated — never derived from user filenames.
        const sourceObjectKey = `originals/${videoId}/1/source`;

        const [created] = await db
          .insert(schema.videos)
          .values({
            id: videoId,
            ownerId,
            title: input.title,
            description: input.description ?? null,
            visibility: input.visibility,
            status: "uploading",
            sourceObjectKey,
          })
          .returning();

        if (!created) {
          throw new AppError("INTERNAL_ERROR", "Failed to create video record.");
        }

        logger.info("video created", {
          videoId: created.id,
          ownerId,
          visibility: created.visibility,
          traceId: request.traceId,
        });

        return reply.status(201).send({ video: toVideoDto(created) });
      },
    );

    app.get("/", async (request, reply) => {
      const query = listVideosQuerySchema.parse(request.query);
      const user = request.user!;
      const conditions = [];

      if (query.mine) {
        conditions.push(eq(schema.videos.ownerId, user.id));
      } else if (user.role !== "admin") {
        // Non-admins discover `public` videos plus their own recordings (`unlisted` is excluded from listing).
        conditions.push(
          or(eq(schema.videos.visibility, "public"), eq(schema.videos.ownerId, user.id)),
        );
      }

      if (query.status !== undefined) {
        conditions.push(eq(schema.videos.status, query.status));
      }
      if (query.cursor !== undefined) {
        const cursorId = uuidSchema.parse(query.cursor);
        conditions.push(lt(schema.videos.id, cursorId));
      }

      const rows = await db
        .select()
        .from(schema.videos)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(schema.videos.id))
        .limit(query.limit + 1);

      const hasMore = rows.length > query.limit;
      const items = hasMore ? rows.slice(0, query.limit) : rows;
      const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

      return reply.status(200).send({
        videos: items.map(toVideoDto),
        nextCursor,
      });
    });

    app.get("/:videoId", async (request, reply) => {
      const { videoId } = request.params as { videoId: string };
      const parsedId = uuidSchema.parse(videoId);
      const user = request.user!;

      const [video] = await db
        .select()
        .from(schema.videos)
        .where(eq(schema.videos.id, parsedId))
        .limit(1);

      // Return 404 for missing OR unauthorized private videos to avoid leaking existence.
      if (
        !video ||
        video.status === "deleted" ||
        (video.visibility === "private" && user.role !== "admin" && video.ownerId !== user.id)
      ) {
        throw new AppError("VIDEO_NOT_FOUND", "Video not found.");
      }

      return reply.status(200).send({ video: toVideoDto(video) });
    });

    app.patch("/:videoId", async (request, reply) => {
      const { videoId } = request.params as { videoId: string };
      const parsedId = uuidSchema.parse(videoId);
      const input = updateVideoRequestSchema.parse(request.body);
      const user = request.user!;

      const [existing] = await db
        .select()
        .from(schema.videos)
        .where(eq(schema.videos.id, parsedId))
        .limit(1);

      if (!existing || existing.status === "deleted") {
        throw new AppError("VIDEO_NOT_FOUND", "Video not found.");
      }
      assertOwnerOrAdmin(existing, user);

      const [updated] = await db
        .update(schema.videos)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.videos.id, parsedId))
        .returning();

      return reply.status(200).send({ video: toVideoDto(updated!) });
    });

    app.delete("/:videoId", async (request, reply) => {
      const { videoId } = request.params as { videoId: string };
      const parsedId = uuidSchema.parse(videoId);
      const user = request.user!;

      const result = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.videos)
          .where(eq(schema.videos.id, parsedId))
          .limit(1);

        if (!existing || existing.status === "deleted") {
          return { kind: "not_found" as const };
        }
        if (user.role !== "admin" && existing.ownerId !== user.id) {
          return { kind: "forbidden" as const };
        }
        if (existing.status === "deleting") {
          return { kind: "ok" as const, video: existing };
        }
        if (!canTransitionVideoStatus(existing.status, "deleting")) {
          return { kind: "invalid_state" as const, from: existing.status };
        }

        const [updated] = await tx
          .update(schema.videos)
          .set({ status: "deleting", updatedAt: new Date() })
          .where(eq(schema.videos.id, parsedId))
          .returning();

        await tx.insert(schema.auditLogs).values({
          id: generateId(),
          actorId: user.id,
          action: "video.delete_requested",
          targetType: "video",
          targetId: parsedId,
          metadata: { previousStatus: existing.status },
          traceId: request.traceId,
        });

        return { kind: "ok" as const, video: updated! };
      });

      if (result.kind === "not_found") {
        throw new AppError("VIDEO_NOT_FOUND", "Video not found.");
      }
      if (result.kind === "forbidden") {
        throw new AppError("FORBIDDEN", "You do not have permission to delete this video.");
      }
      if (result.kind === "invalid_state") {
        throw new AppError(
          "INVALID_STATE_TRANSITION",
          `Cannot delete video in status "${result.from}".`,
        );
      }

      logger.info("video deletion initiated", {
        videoId: parsedId,
        actorId: user.id,
        traceId: request.traceId,
      });

      return reply.status(200).send({ video: toVideoDto(result.video) });
    });
  };

  return { plugin };
}
