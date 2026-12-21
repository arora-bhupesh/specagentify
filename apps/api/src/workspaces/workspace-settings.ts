import { type WorkspaceSettings, workspaceSettingsSchema } from '@specagentify/shared';

/**
 * The settings in effect. Fails closed: settings that don't parse require MFA
 * and allow no AI. Live evaluations need AI to be allowed too, so turning AI
 * off also turns them off.
 */
export function effectiveSettings(settings: unknown): WorkspaceSettings {
  const parsed = workspaceSettingsSchema.safeParse(settings ?? {});
  if (!parsed.success) {
    return { requireMfa: true, aiEnrichment: false, aiLiveEvals: false };
  }
  const { data } = parsed;
  return { ...data, aiLiveEvals: data.aiEnrichment && data.aiLiveEvals };
}

export function requiresMfa(settings: unknown): boolean {
  return effectiveSettings(settings).requireMfa;
}
