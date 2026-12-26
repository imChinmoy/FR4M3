import { z } from "zod";
import { uuidSchema } from "./messages.js";

export const videoFinishedNotificationSchema = z.object({
  eventId: uuidSchema,
  eventType: z.enum(["video.processing.completed", "video.processing.failed"]),
  videoId: uuidSchema,
  ownerId: uuidSchema,
  ownerEmail: z.string().email(),
  title: z.string().min(1),
  status: z.enum(["published", "failed"]),
  version: z.number().int().positive(),
  durationSeconds: z.number().int().nonnegative().nullable().optional(),
  renditions: z.array(z.string()).default([]),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  occurredAt: z.string().datetime({ offset: true }),
  traceId: uuidSchema,
});
export type VideoFinishedNotification = z.infer<typeof videoFinishedNotificationSchema>;

export const webhookProcessingCallbackSchema = z.object({
  eventId: uuidSchema,
  videoId: uuidSchema,
  status: z.enum(["published", "failed"]),
  version: z.number().int().positive().default(1),
  durationSeconds: z.number().int().nonnegative().nullable().optional(),
  renditions: z.array(z.string()).default([]),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  occurredAt: z.string().datetime({ offset: true }),
});
export type WebhookProcessingCallback = z.infer<typeof webhookProcessingCallbackSchema>;
