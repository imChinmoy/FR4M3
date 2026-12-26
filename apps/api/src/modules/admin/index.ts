import type { FastifyPluginAsync } from "fastify";
import {
  AppError,
  generateId,
  listUsersQuerySchema,
  updateUserRoleRequestSchema,
  uuidSchema,
} from "@fr4m3/contracts";
import { and, desc, eq, lt, schema, type Database } from "@fr4m3/db";
import type { Logger } from "@fr4m3/logger";
import type { AuthModule } from "../auth/index.js";

export interface AdminModuleOptions {
  db: Database;
  auth: AuthModule;
  logger: Logger;
}

export interface AdminModule {
  plugin: FastifyPluginAsync;
}

/**
 * Deep admin module (Milestone 1 slice):
 * Manages user listing and audited role promotion (`viewer` -> `uploader` / `admin`).
 */
export function createAdminModule(options: AdminModuleOptions): AdminModule {
  const { db, auth, logger } = options;

  const plugin: FastifyPluginAsync = async (app) => {
    app.addHook("preHandler", auth.requireAuth);
    app.addHook("preHandler", auth.requireRole("admin"));

    app.get("/users", async (request, reply) => {
      const query = listUsersQuerySchema.parse(request.query);
      const conditions = [];

      if (query.role !== undefined) {
        conditions.push(eq(schema.users.role, query.role));
      }
      if (query.cursor !== undefined) {
        const cursorId = uuidSchema.parse(query.cursor);
        conditions.push(lt(schema.users.id, cursorId));
      }

      const rows = await db
        .select({
          id: schema.users.id,
          email: schema.users.email,
          role: schema.users.role,
          createdAt: schema.users.createdAt,
        })
        .from(schema.users)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(schema.users.id))
        .limit(query.limit + 1);

      const hasMore = rows.length > query.limit;
      const items = hasMore ? rows.slice(0, query.limit) : rows;
      const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

      return reply.status(200).send({
        users: items.map((u) => ({
          id: u.id,
          email: u.email,
          role: u.role,
          createdAt: u.createdAt.toISOString(),
        })),
        nextCursor,
      });
    });

    app.patch("/users/:userId", async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const parsedId = uuidSchema.parse(userId);
      const input = updateUserRoleRequestSchema.parse(request.body);
      const actorId = request.user!.id;

      const updated = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: schema.users.id, role: schema.users.role })
          .from(schema.users)
          .where(eq(schema.users.id, parsedId))
          .limit(1);

        if (!existing) {
          return null;
        }

        const [row] = await tx
          .update(schema.users)
          .set({ role: input.role, updatedAt: new Date() })
          .where(eq(schema.users.id, parsedId))
          .returning({
            id: schema.users.id,
            email: schema.users.email,
            role: schema.users.role,
            createdAt: schema.users.createdAt,
          });

        await tx.insert(schema.auditLogs).values({
          id: generateId(),
          actorId,
          action: "user.role_updated",
          targetType: "user",
          targetId: parsedId,
          metadata: { previousRole: existing.role, newRole: input.role },
          traceId: request.traceId,
        });

        return row ?? null;
      });

      if (!updated) {
        throw new AppError("USER_NOT_FOUND", "User not found.");
      }

      logger.info("user role updated", {
        actorId,
        targetUserId: parsedId,
        newRole: input.role,
        traceId: request.traceId,
      });

      return reply.status(200).send({
        user: {
          id: updated.id,
          email: updated.email,
          role: updated.role,
          createdAt: updated.createdAt.toISOString(),
        },
      });
    });
  };

  return { plugin };
}
