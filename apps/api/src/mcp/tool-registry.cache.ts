import { Injectable } from '@nestjs/common';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { READ_METHODS } from '@specagentify/shared';
import type { WireTool } from '@specagentify/tool-engine';
import { PrismaService } from '../prisma/prisma.service';
import { effectiveTool, type ToolRow, wirePreview } from '../tools/effective';

export interface RegisteredTool {
  id: string;
  wire: WireTool;
  /** GET/HEAD/OPTIONS: the rule `ExecutionService` enforces. */
  readOnly: boolean;
  /** Toolset rules match these (S20). */
  canonicalName: string;
  /** Effective tags (overrides ⊕ enrichment ⊕ spec). */
  tags: string[];
  qualityScore: number | null;
}

/** One project's `tools/list`, precomputed (D5, W8). */
export class ToolRegistry {
  readonly byName: Map<string, RegisteredTool>;
  private readonly ajv = new AjvJsonSchemaValidator();
  private readonly validators = new Map<string, ((value: unknown) => boolean) | null>();

  constructor(
    readonly version: number,
    readonly tools: readonly RegisteredTool[],
  ) {
    this.byName = new Map(tools.map((tool) => [tool.wire.name, tool]));
  }

  /**
   * Validator for the tool's advertised output schema, compiled on first use
   * with the SDK's own Ajv setup, so we accept exactly what clients accept.
   * A schema that won't compile validates nothing (→ mismatch result).
   */
  outputValidator(tool: RegisteredTool): ((value: unknown) => boolean) | undefined {
    const schema = tool.wire.outputSchema;
    if (!schema) return undefined;
    let validator = this.validators.get(tool.wire.name);
    if (validator === undefined) {
      try {
        const compiled = this.ajv.getValidator(schema as never);
        validator = (value) => compiled(value).valid;
      } catch {
        validator = null;
      }
      this.validators.set(tool.wire.name, validator);
    }
    return validator ?? (() => false);
  }
}

const toolSelect = {
  id: true,
  canonicalName: true,
  wireName: true,
  method: true,
  enabled: true,
  base: true,
  enrichment: true,
  overrides: true,
  qualityScore: true,
} as const;

const MAX_PROJECTS = 100;

/**
 * Per-project registries keyed by `Project.toolsVersion` (every tool write
 * bumps it). In memory, LRU. A registry is tagged with the version the
 * caller read BEFORE loading tools: a concurrent write can only make an
 * entry look stale (rebuilt next time), never make stale tools look fresh.
 */
@Injectable()
export class ToolRegistryCache {
  private readonly entries = new Map<string, ToolRegistry>();
  private readonly building = new Map<
    string,
    { version: number; promise: Promise<ToolRegistry> }
  >();

  constructor(private readonly prisma: PrismaService) {}

  async get(
    workspaceId: string,
    projectId: string,
    version: number,
  ): Promise<ToolRegistry> {
    const cached = this.entries.get(projectId);
    if (cached && cached.version >= version) {
      this.entries.delete(projectId);
      this.entries.set(projectId, cached);
      return cached;
    }
    const pending = this.building.get(projectId);
    if (pending && pending.version >= version) return pending.promise;

    const promise = this.build(workspaceId, projectId, version).then((registry) => {
      const current = this.entries.get(projectId);
      if (!current || current.version <= registry.version) {
        this.entries.delete(projectId);
        this.entries.set(projectId, registry);
        while (this.entries.size > MAX_PROJECTS) {
          this.entries.delete(this.entries.keys().next().value!);
        }
      }
      return registry;
    });
    const entry = { version, promise };
    this.building.set(projectId, entry);
    void promise
      .finally(() => {
        if (this.building.get(projectId) === entry) this.building.delete(projectId);
      })
      .catch(() => undefined);
    return promise;
  }

  private async build(
    workspaceId: string,
    projectId: string,
    version: number,
  ): Promise<ToolRegistry> {
    const rows = await this.prisma.tool.findMany({
      where: { workspaceId, projectId, enabled: true, removedFromSpecAt: null },
      select: toolSelect,
    });
    const tools = rows
      .map((row) => {
        const effective = effectiveTool(row as unknown as ToolRow);
        return {
          id: row.id,
          wire: wirePreview(effective),
          readOnly: READ_METHODS.includes(row.method.toUpperCase()),
          canonicalName: row.canonicalName,
          tags: [...(effective.tags ?? [])],
          qualityScore: row.qualityScore,
        };
      })
      .sort((a, b) =>
        a.wire.name < b.wire.name ? -1 : a.wire.name > b.wire.name ? 1 : 0,
      );
    return new ToolRegistry(version, tools);
  }
}
