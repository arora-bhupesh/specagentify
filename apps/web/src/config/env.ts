import { z } from 'zod';

const envSchema = z
  .object({
    VITE_API_BASE_URL: z.string().default('/api'),
    VITE_DISABLE_AUTH: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    VITE_SUPABASE_URL: z.string().url().optional(),
    VITE_SUPABASE_ANON_KEY: z.string().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.VITE_DISABLE_AUTH) {
      if (!data.VITE_SUPABASE_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VITE_SUPABASE_URL'],
          message: 'VITE_SUPABASE_URL is required when auth is enabled',
        });
      }
      if (!data.VITE_SUPABASE_ANON_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VITE_SUPABASE_ANON_KEY'],
          message: 'VITE_SUPABASE_ANON_KEY is required when auth is enabled',
        });
      }
    }
  });

export type WebEnv = z.infer<typeof envSchema>;

export const webEnv: WebEnv = envSchema.parse(import.meta.env);
