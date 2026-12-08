import type {
  Project as ProjectRow,
  ProjectEnvironment as EnvironmentRow,
} from '@specagentify/database';
import {
  type Environment,
  PROJECT_RESTORE_WINDOW_DAYS,
  type Project,
  type ProjectDetail,
  projectSettingsSchema,
} from '@specagentify/shared';

export const RESTORE_WINDOW_MS = PROJECT_RESTORE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export function restorableUntil(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + RESTORE_WINDOW_MS);
}

export function toEnvironment(row: EnvironmentRow): Environment {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    extraAllowedHosts: row.extraAllowedHosts,
    isDefault: row.isDefault,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Stored settings parsed with defaults; unknown/stale keys are dropped. */
export function parseProjectSettings(value: unknown) {
  const parsed = projectSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : projectSettingsSchema.parse({});
}

export type ProjectWithEnvironments = ProjectRow & { environments: EnvironmentRow[] };

/** Environments sorted: default first, then by name. */
export function sortEnvironments(rows: EnvironmentRow[]): EnvironmentRow[] {
  return [...rows].sort((a, b) =>
    a.isDefault !== b.isDefault ? (a.isDefault ? -1 : 1) : a.name.localeCompare(b.name),
  );
}

export function toProject(row: ProjectWithEnvironments): Project {
  const defaultEnvironment = row.environments.find((env) => env.isDefault) ?? null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    toolNamePrefix: row.toolNamePrefix,
    settings: parseProjectSettings(row.settings),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
    restorableUntil: row.deletedAt
      ? restorableUntil(row.deletedAt).toISOString()
      : null,
    defaultEnvironment: defaultEnvironment ? toEnvironment(defaultEnvironment) : null,
    environmentCount: row.environments.length,
  };
}

export function toProjectDetail(row: ProjectWithEnvironments): ProjectDetail {
  return {
    ...toProject(row),
    environments: sortEnvironments(row.environments).map(toEnvironment),
  };
}
