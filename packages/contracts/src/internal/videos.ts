import { z } from "zod";
import { videoStatusSchema, videoVisibilitySchema } from "./domain.js";
import { uuidSchema } from "./messages.js";

export const createVideoRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).optional(),
  visibility: videoVisibilitySchema.default("private"),
  consentConfirmed: z.literal(true, {
    errorMap: () => ({ message: "Uploader must confirm permission to publish this recording." }),
  }),
});
export type CreateVideoRequest = z.infer<typeof createVideoRequestSchema>;

export const updateVideoRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    visibility: videoVisibilitySchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided for update.",
  });
export type UpdateVideoRequest = z.infer<typeof updateVideoRequestSchema>;

export const listVideosQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).optional(),
  status: videoStatusSchema.optional(),
  mine: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});
export type ListVideosQuery = z.infer<typeof listVideosQuerySchema>;

export const videoDtoSchema = z.object({
  id: uuidSchema,
  ownerId: uuidSchema,
  title: z.string(),
  description: z.string().nullable(),
  visibility: videoVisibilitySchema,
  status: videoStatusSchema,
  durationSeconds: z.number().int().nullable(),
  publishedVersion: z.number().int().nullable(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type VideoDto = z.infer<typeof videoDtoSchema>;
