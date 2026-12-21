import { z } from 'zod';
import { authUserSchema } from '../auth/auth.schema';
import { permissions, workspaceRoles } from '../authz/permissions';

/** Header naming the workspace a request acts in (validated membership). */
export const WORKSPACE_HEADER = 'X-Workspace-Id';

export const workspaceRoleSchema = z.enum(workspaceRoles);

/** Typed `Workspace.settings`; later stories add keys with defaults. */
export const workspaceSettingsSchema = z.object({
  /** Enforced from S18 (MFA). */
  requireMfa: z.boolean().default(false),
  /** Tool definitions may be sent to the configured AI provider (S15). */
  aiEnrichment: z.boolean().default(false),
  /** Evaluations may call read-only tools and show the results to the AI (S17). */
  aiLiveEvals: z.boolean().default(false),
});

/** A patch: only the keys sent change. */
const workspaceSettingsPatchSchema = z
  .object({
    requireMfa: z.boolean(),
    aiEnrichment: z.boolean(),
    aiLiveEvals: z.boolean(),
  })
  .partial()
  .strict();

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(80, 'Keep the name under 80 characters');

/** A workspace as seen by one member: includes their role and permissions. */
export const workspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  /** The viewer's own personal workspace. */
  personal: z.boolean(),
  role: workspaceRoleSchema,
  permissions: z.array(z.enum(permissions)),
  settings: workspaceSettingsSchema,
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
});

export type WorkspaceView = z.infer<typeof workspaceSchema>;

export const workspaceListSchema = z.object({
  items: z.array(workspaceSchema),
});

export type WorkspaceList = z.infer<typeof workspaceListSchema>;

export const updateWorkspaceSchema = z
  .object({
    version: z.number().int().positive(),
    name: workspaceNameSchema.optional(),
    settings: workspaceSettingsPatchSchema.optional(),
  })
  .strict();

export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;

/** `GET /api/auth/me`: everything the web needs to boot the shell. */
export const sessionSchema = z.object({
  user: authUserSchema,
  workspaces: z.array(workspaceSchema),
  /** Workspace to open when the client has no remembered choice. */
  defaultWorkspaceId: z.uuid(),
  /** Assurance level of this session: `aal2` once a second factor was verified. */
  aal: z.enum(['aal1', 'aal2']).nullable(),
  /** The AI provider this server sends tool definitions to, if any (S15). */
  aiProvider: z.string().nullable().default(null),
});

export type Session = z.infer<typeof sessionSchema>;

/** `POST /api/workspaces`: a new team workspace. */
export const createWorkspaceSchema = z.object({ name: workspaceNameSchema }).strict();

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

/** `DELETE /api/workspaces/:id`: the current name, typed to confirm. */
export const deleteWorkspaceSchema = z
  .object({ confirmName: z.string().max(200) })
  .strict();

export type DeleteWorkspaceInput = z.infer<typeof deleteWorkspaceSchema>;

/** Team workspaces one user may own. */
export const MAX_OWNED_TEAM_WORKSPACES = 20;
