import { z } from 'zod';

const envSchema = z
  .object({
    VITE_API_BASE_URL: z.string().default('/api'),
    /**
     * Where AI clients reach the API (MCP endpoint origin), e.g.
     * `https://api.example.com`. Never guessed from the page's own address.
     * The build rejects a bad value (vite.config.ts); at runtime one degrades
     * to "not configured" rather than taking the whole app down.
     */
    VITE_PUBLIC_API_URL: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z
        .url({ protocol: /^https?$/ })
        .refine((v) => !/[?#]/.test(v), 'must not contain a query or fragment')
        .transform((v) => v.replace(/\/+$/, ''))
        .optional()
        .catch(undefined),
    ),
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

/** Exported for tests. */
export const parseWebEnv = (env: Record<string, unknown>): WebEnv =>
  envSchema.parse(env);

export const webEnv: WebEnv = parseWebEnv(import.meta.env);

/** Local API in `pnpm dev` (see vite.config.ts). */
const DEV_PUBLIC_API_URL = 'http://localhost:3000';

/** Base URL AI clients use, or null when a production build wasn't given one. */
export function publicApiUrl(
  env: Pick<WebEnv, 'VITE_PUBLIC_API_URL'> = webEnv,
): string | null {
  return env.VITE_PUBLIC_API_URL ?? (import.meta.env.DEV ? DEV_PUBLIC_API_URL : null);
}

/**
 * The MCP endpoint of a project, or of one of its toolsets (S20); null when
 * the public URL is unknown.
 */
export function mcpUrl(
  slug: string,
  toolsetSlug?: string | null,
  base = publicApiUrl(),
): string | null {
  if (!base) return null;
  const path = toolsetSlug
    ? `${encodeURIComponent(slug)}/${encodeURIComponent(toolsetSlug)}`
    : encodeURIComponent(slug);
  return `${base}/mcp/${path}`;
}
