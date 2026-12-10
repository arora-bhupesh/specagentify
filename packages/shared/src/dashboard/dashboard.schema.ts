import { z } from 'zod';

/**
 * The first-run checklist (S16), in order. Derived from existing data; no
 * table of its own.
 */
export const onboardingStepIds = [
  'project',
  'environment',
  'tools',
  'auth',
  'apiKey',
  'mcpCall',
] as const;

export type OnboardingStepId = (typeof onboardingStepIds)[number];

export const onboardingSchema = z.object({
  steps: z.array(z.object({ id: z.enum(onboardingStepIds), done: z.boolean() })),
  complete: z.boolean(),
  /** Newest live project: step links point at it. */
  project: z.object({ slug: z.string(), name: z.string() }).nullable(),
});

export type Onboarding = z.infer<typeof onboardingSchema>;

export const attentionSchema = z.object({
  /** Operations that failed in the last 7 days. */
  failedOperations: z.number().int().nonnegative(),
  /** Tools a critical lint finding disabled until someone reviews them. */
  reviewRequiredTools: z.number().int().nonnegative(),
  /** Live keys expiring within 14 days; null when the caller can't manage keys. */
  expiringKeys: z.number().int().nonnegative().nullable(),
});

export type Attention = z.infer<typeof attentionSchema>;

export const dashboardSchema = z.object({
  onboarding: onboardingSchema,
  attention: attentionSchema,
});

export type Dashboard = z.infer<typeof dashboardSchema>;

export const demoProjectSchema = z.object({
  project: z.object({ slug: z.string(), name: z.string() }),
  /** The import that creates the tools; null when nothing had to be imported. */
  operationId: z.uuid().nullable(),
  created: z.boolean(),
});

export type DemoProject = z.infer<typeof demoProjectSchema>;
