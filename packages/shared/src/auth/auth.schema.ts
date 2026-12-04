import { z } from 'zod';

export const authUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string().nullable().optional(),
  avatarUrl: z.union([z.string().url(), z.null()]).optional(),
});

export type AuthUser = z.infer<typeof authUserSchema>;

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  displayName: z.string().min(1).max(120).optional(),
});

export type SignupInput = z.infer<typeof signupSchema>;

/** Fixed dev user when VITE_DISABLE_AUTH / DISABLE_AUTH is enabled */
export const DEV_AUTH_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'dev@specagentify.local',
  displayName: 'Local Dev User',
  avatarUrl: null,
};
