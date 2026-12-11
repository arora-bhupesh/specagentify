export const auditActorTypes = ['user', 'apiKey', 'oauthClient', 'system'] as const;

export type AuditActorType = (typeof auditActorTypes)[number];

/**
 * Every audited action, as `<resource>.<past-tense verb>`. Feature stories
 * append their actions here so the audit UI and API filters stay typed.
 */
export const auditActions = [
  'user.provisioned',
  'workspace.created',
  'workspace.updated',
  'project.created',
  'project.updated',
  'project.deleted',
  'project.restored',
  'project.slug_changed',
  'environment.created',
  'environment.updated',
  'environment.deleted',
  'operation.retried',
  'operation.requeued',
  'operation.cancelled',
  'import.committed',
  'tool.created',
  'tool.definition_changed',
  'tool.deleted',
  'tool.reviewed',
  'tool.enabled_changed',
  'credential.created',
  'credential.updated',
  'credential.deleted',
  'credential.activated',
  'credential.deactivated',
  'apikey.created',
  'apikey.updated',
  'apikey.rotated',
  'apikey.revoked',
  'apikey.deleted',
  'activity.exported',
  'toolset.created',
  'toolset.updated',
  'toolset.deleted',
  'policy.created',
  'policy.updated',
  'policy.deleted',
  'hook.created',
  'hook.updated',
  'hook.deleted',
] as const;

export type AuditAction = (typeof auditActions)[number];
