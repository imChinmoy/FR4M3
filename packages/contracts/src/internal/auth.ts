import { z } from "zod";
import { userRoleSchema } from "./domain.js";
import { uuidSchema } from "./messages.js";

export const registerRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z
    .string()
    .min(10, "Password must be at least 10 characters long.")
    .max(128, "Password must be at most 128 characters long."),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const authUserSchema = z.object({
  id: uuidSchema,
  email: z.string().email(),
  role: userRoleSchema,
  createdAt: z.string().datetime({ offset: true }),
});
export type AuthUserDto = z.infer<typeof authUserSchema>;
