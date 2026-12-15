import { z } from 'zod';
import { auditActions } from '../audit/audit.schema';
import { paginationQuerySchema } from '../common/pagination';
import { workspaceRoleSchema } from '../workspaces/workspace.schema';

/** Invites last a week and work once. */
export const INVITE_TTL_DAYS = 7;
/** Open invites per workspace. */
export const MAX_PENDING_INVITES = 100;
/** Invites one person may send per day, across workspaces (spam relay cap). */
export const INVITES_PER_INVITER_PER_DAY = 50;

export const memberSchema = z.object({
  userId: z.uuid(),
  email: z.string(),
  displayName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  role: workspaceRoleSchema,
  joinedAt: z.iso.datetime(),
  /** The caller. */
  you: z.boolean(),
});

export type MemberView = z.infer<typeof memberSchema>;

export const memberListSchema = z.object({ items: z.array(memberSchema) });

export type MemberList = z.infer<typeof memberListSchema>;

export const updateMemberSchema = z.object({ role: workspaceRoleSchema }).strict();

export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

export const createInviteSchema = z
  .object({
    email: z.email('Enter a valid email address').max(254),
    role: workspaceRoleSchema,
  })
  .strict();

export type CreateInviteInput = z.infer<typeof createInviteSchema>;

export const inviteSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: workspaceRoleSchema,
  invitedById: z.uuid(),
  /** Null when the inviter's account is gone. */
  invitedByEmail: z.string().nullable(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});

export type InviteView = z.infer<typeof inviteSchema>;

export const inviteListSchema = z.object({ items: z.array(inviteSchema) });

export type InviteList = z.infer<typeof inviteListSchema>;

export const inviteCreatedSchema = z.object({
  invite: inviteSchema,
  /** Shown once. Only the invited address can accept it. */
  inviteUrl: z.string(),
  /** False when no email provider is configured: share the link yourself. */
  emailed: z.boolean(),
});

export type InviteCreated = z.infer<typeof inviteCreatedSchema>;

/** Body of `POST /api/invites/lookup` and `/accept`: the token stays out of URLs. */
export const inviteTokenSchema = z
  .object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/, 'Invalid token') })
  .strict();

export type InviteTokenInput = z.infer<typeof inviteTokenSchema>;

export const inviteLookupSchema = z.object({
  workspaceName: z.string(),
  role: workspaceRoleSchema,
  invitedBy: z.string().nullable(),
  emailMasked: z.string(),
  /** Whether the signed-in address is the invited one. */
  emailMatches: z.boolean(),
  expiresAt: z.iso.datetime(),
});

export type InviteLookup = z.infer<typeof inviteLookupSchema>;

export const inviteAcceptedSchema = z.object({ workspaceId: z.uuid() });

export type InviteAccepted = z.infer<typeof inviteAcceptedSchema>;

const auditFilters = {
  actorId: z.string().trim().min(1).max(200).optional(),
  action: z.enum(auditActions).optional(),
  targetType: z.string().trim().min(1).max(40).optional(),
  targetId: z.string().trim().min(1).max(200).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
};

export const auditQuerySchema = paginationQuerySchema.extend(auditFilters);

export type AuditQuery = z.input<typeof auditQuerySchema>;

export const auditExportQuerySchema = z.object(auditFilters);

export type AuditExportQuery = z.input<typeof auditExportQuerySchema>;

/** Rows in one audit CSV export. */
export const AUDIT_EXPORT_MAX_ROWS = 50_000;

export const auditEventSchema = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  /** A string so a client built before a new action still parses. */
  action: z.string(),
  actor: z.object({
    type: z.string(),
    id: z.string().nullable(),
    /** Email, key name or "System"; null when it no longer resolves. */
    label: z.string().nullable(),
  }),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
  metadata: z.unknown().nullable(),
});

export type AuditEventView = z.infer<typeof auditEventSchema>;

/** The caller's own security-relevant actions, across their workspaces. */
export const securityEventActions = [
  'user.provisioned',
  'workspace.created',
  'workspace.updated',
  'workspace.deleted',
  'workspace.exported',
  'apikey.created',
  'apikey.rotated',
  'apikey.revoked',
  'apikey.deleted',
  'mcp_grant.created',
  'mcp_grant.revoked',
  'credential.created',
  'credential.updated',
  'credential.deleted',
  'credential.oauth_connected',
  'credential.oauth_disconnected',
  'invite.created',
  'invite.accepted',
  'member.role_changed',
  'member.removed',
  'member.left',
  'activity.exported',
  'audit.exported',
] as const;

export const securityEventSchema = z.object({
  id: z.uuid(),
  action: z.string(),
  createdAt: z.iso.datetime(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  workspaceName: z.string().nullable(),
});

export type SecurityEvent = z.infer<typeof securityEventSchema>;

export const securityEventListSchema = z.object({
  items: z.array(securityEventSchema),
});

export type SecurityEventList = z.infer<typeof securityEventListSchema>;
