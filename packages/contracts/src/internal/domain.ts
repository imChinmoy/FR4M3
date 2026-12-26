import { z } from "zod";

export const userRoleSchema = z.enum(["viewer", "uploader", "admin"]);
export type UserRole = z.infer<typeof userRoleSchema>;

export const videoVisibilitySchema = z.enum(["public", "unlisted", "private"]);
export type VideoVisibility = z.infer<typeof videoVisibilitySchema>;

export const videoStatusSchema = z.enum([
  "uploading",
  "processing",
  "published",
  "failed",
  "deleting",
  "deleted",
]);
export type VideoStatus = z.infer<typeof videoStatusSchema>;

export const uploadStatusSchema = z.enum([
  "initiated",
  "uploading",
  "completed",
  "aborted",
  "expired",
  "failed",
]);
export type UploadStatus = z.infer<typeof uploadStatusSchema>;

export const uploadPartStatusSchema = z.enum(["pending", "uploaded"]);
export type UploadPartStatus = z.infer<typeof uploadPartStatusSchema>;

export const jobTypeSchema = z.enum(["transcode", "caption", "thumbnail"]);
export type JobType = z.infer<typeof jobTypeSchema>;

export const jobStatusSchema = z.enum([
  "queued",
  "running",
  "retrying",
  "succeeded",
  "failed",
  "cancelled",
]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const renditionStatusSchema = z.enum(["ready", "failed"]);
export type RenditionStatus = z.infer<typeof renditionStatusSchema>;

const VIDEO_TRANSITIONS: Record<VideoStatus, ReadonlySet<VideoStatus>> = {
  uploading: new Set(["processing", "failed"]),
  processing: new Set(["published", "failed"]),
  published: new Set(["deleting"]),
  failed: new Set(["deleting"]),
  deleting: new Set(["deleted"]),
  deleted: new Set(),
};

const JOB_TRANSITIONS: Record<JobStatus, ReadonlySet<JobStatus>> = {
  queued: new Set(["running", "cancelled"]),
  running: new Set(["succeeded", "retrying", "failed"]),
  retrying: new Set(["queued"]),
  succeeded: new Set(),
  failed: new Set(["queued"]),
  cancelled: new Set(),
};

export function canTransitionVideoStatus(from: VideoStatus, to: VideoStatus): boolean {
  return VIDEO_TRANSITIONS[from].has(to);
}

export function canTransitionJobStatus(from: JobStatus, to: JobStatus): boolean {
  return JOB_TRANSITIONS[from].has(to);
}
