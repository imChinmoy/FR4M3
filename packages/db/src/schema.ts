import { sql } from "drizzle-orm";
import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const userRoleEnum = pgEnum("user_role", ["viewer", "uploader", "admin"]);
export const videoVisibilityEnum = pgEnum("video_visibility", ["public", "unlisted", "private"]);
export const videoStatusEnum = pgEnum("video_status", [
  "uploading",
  "processing",
  "published",
  "failed",
  "deleting",
  "deleted",
]);
export const uploadStatusEnum = pgEnum("upload_status", [
  "initiated",
  "uploading",
  "completed",
  "aborted",
  "expired",
  "failed",
]);
export const uploadPartStatusEnum = pgEnum("upload_part_status", ["pending", "uploaded"]);
export const jobTypeEnum = pgEnum("job_type", ["transcode", "caption", "thumbnail"]);
export const jobStatusEnum = pgEnum("job_status", [
  "queued",
  "running",
  "retrying",
  "succeeded",
  "failed",
  "cancelled",
]);
export const renditionStatusEnum = pgEnum("rendition_status", ["ready", "failed"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: userRoleEnum("role").notNull().default("viewer"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    familyId: uuid("family_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("refresh_tokens_family_idx").on(table.familyId)],
);

export const videos = pgTable(
  "videos",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    title: varchar("title", { length: 200 }).notNull(),
    description: text("description"),
    visibility: videoVisibilityEnum("visibility").notNull().default("private"),
    status: videoStatusEnum("status").notNull().default("uploading"),
    durationSeconds: integer("duration_seconds"),
    sourceObjectKey: text("source_object_key").notNull(),
    publishedVersion: integer("published_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("videos_status_created_idx").on(table.status, table.createdAt),
    index("videos_owner_created_idx").on(table.ownerId, table.createdAt),
  ],
);

export const uploads = pgTable(
  "uploads",
  {
    id: uuid("id").primaryKey(),
    videoId: uuid("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    storageUploadId: text("storage_upload_id").notNull(),
    objectKey: text("object_key").notNull().unique(),
    expectedSize: bigint("expected_size", { mode: "bigint" }).notNull(),
    completedSize: bigint("completed_size", { mode: "bigint" }),
    status: uploadStatusEnum("status").notNull().default("initiated"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("uploads_video_idx").on(table.videoId)],
);

export const uploadParts = pgTable(
  "upload_parts",
  {
    uploadId: uuid("upload_id")
      .notNull()
      .references(() => uploads.id, { onDelete: "cascade" }),
    partNumber: integer("part_number").notNull(),
    etag: text("etag"),
    checksum: text("checksum"),
    sizeBytes: bigint("size_bytes", { mode: "bigint" }),
    status: uploadPartStatusEnum("status").notNull().default("pending"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.uploadId, table.partNumber] })],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey(),
    videoId: uuid("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    type: jobTypeEnum("type").notNull(),
    rendition: varchar("rendition", { length: 32 }),
    version: integer("version").notNull(),
    status: jobStatusEnum("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lockedBy: varchar("locked_by", { length: 128 }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    errorCode: varchar("error_code", { length: 64 }),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    unique("jobs_logical_unique")
      .on(table.videoId, table.type, table.rendition, table.version)
      .nullsNotDistinct(),
    index("jobs_status_next_attempt_idx").on(table.status, table.nextAttemptAt),
    index("jobs_lease_until_idx").on(table.leaseUntil),
    index("jobs_video_created_idx").on(table.videoId, table.createdAt),
  ],
);

export const videoRenditions = pgTable(
  "video_renditions",
  {
    id: uuid("id").primaryKey(),
    videoId: uuid("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    rendition: varchar("rendition", { length: 32 }).notNull(),
    manifestObjectKey: text("manifest_object_key").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bitrateKbps: integer("bitrate_kbps").notNull(),
    segmentCount: integer("segment_count").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "bigint" }).notNull(),
    status: renditionStatusEnum("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("video_renditions_unique").on(table.videoId, table.version, table.rendition),
  ],
);

export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey(),
    aggregateType: varchar("aggregate_type", { length: 64 }).notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    eventType: varchar("event_type", { length: 128 }).notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (table) => [
    index("outbox_unsent_idx")
      .on(table.createdAt)
      .where(sql`${table.sentAt} IS NULL`),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    route: varchar("route", { length: 200 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    requestHash: text("request_hash").notNull(),
    responseStatus: integer("response_status").notNull(),
    responseBody: jsonb("response_body").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.route, table.idempotencyKey] })],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    action: varchar("action", { length: 128 }).notNull(),
    targetType: varchar("target_type", { length: 64 }).notNull(),
    targetId: uuid("target_id").notNull(),
    metadata: jsonb("metadata").notNull(),
    traceId: uuid("trace_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_logs_target_idx").on(table.targetType, table.targetId, table.createdAt),
    index("audit_logs_actor_idx").on(table.actorId, table.createdAt),
  ],
);

export const processedEvents = pgTable(
  "processed_events",
  {
    consumerName: varchar("consumer_name", { length: 128 }).notNull(),
    eventId: uuid("event_id").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.consumerName, table.eventId] })],
);

export const watchProgress = pgTable(
  "watch_progress",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: uuid("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    positionSeconds: integer("position_seconds").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.videoId] })],
);

export const videoStatsDaily = pgTable(
  "video_stats_daily",
  {
    videoId: uuid("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    views: bigint("views", { mode: "bigint" }).notNull().default(sql`0`),
    watchSeconds: bigint("watch_seconds", { mode: "bigint" }).notNull().default(sql`0`),
    uniqueViewers: bigint("unique_viewers", { mode: "bigint" }).notNull().default(sql`0`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.videoId, table.day] })],
);

export const videoViewersDaily = pgTable(
  "video_viewers_daily",
  {
    videoId: uuid("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.videoId, table.day, table.userId] })],
);
