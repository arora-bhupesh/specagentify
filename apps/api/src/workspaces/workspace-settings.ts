import { workspaceSettingsSchema } from '@specagentify/shared';

/** Fails closed: settings that don't parse are treated as requiring MFA. */
export function requiresMfa(settings: unknown): boolean {
  const parsed = workspaceSettingsSchema.safeParse(settings ?? {});
  return parsed.success ? parsed.data.requireMfa : true;
}

/** Fails closed: settings that don't parse mean "not allowed". */
export function aiAllowed(settings: unknown): boolean {
  const parsed = workspaceSettingsSchema.safeParse(settings ?? {});
  return parsed.success && parsed.data.aiEnrichment;
}
