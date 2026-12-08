export const auditActorTypes = ['user', 'apiKey', 'oauthClient', 'system'] as const;

export type AuditActorType = (typeof auditActorTypes)[number];

/**
 * Every audited action, as `<resource>.<past-tense verb>`. Feature stories
 * append their actions here so the audit UI and API filters stay typed.
 */
export const auditActions = ['user.provisioned'] as const;

export type AuditAction = (typeof auditActions)[number];
