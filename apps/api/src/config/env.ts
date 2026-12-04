import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().min(1),
    DIRECT_URL: z.string().min(1),
    CORS_ORIGIN: z.string().min(1),
    DISABLE_AUTH: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    SUPABASE_URL: z.string().url().optional(),
    SUPABASE_JWT_SECRET: z.string().optional(),
    AWS_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ENDPOINT: z.string().url().optional(),
    S3_FORCE_PATH_STYLE: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    AWS_ACCESS_KEY_ID: z.string().optional(),
    AWS_SECRET_ACCESS_KEY: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production' && data.DISABLE_AUTH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'DISABLE_AUTH cannot be enabled when NODE_ENV=production',
      });
    }
    if (!data.DISABLE_AUTH && !data.SUPABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'SUPABASE_URL is required when DISABLE_AUTH is false',
        path: ['SUPABASE_URL'],
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export function parseEnv(config: Record<string, unknown>): AppEnv {
  return envSchema.parse(config);
}

export function loadEnv(): AppEnv {
  return parseEnv(process.env as Record<string, unknown>);
}
