import { Injectable } from '@nestjs/common';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { READ_METHODS, type ToolOverrides } from '@specagentify/shared';
import type { WireTool } from '@specagentify/tool-engine';
import { hasResponseHooks } from '../hooks/engine/engine';
import { loadHooks } from '../hooks/hook-records';
import { loadGuidance } from '../policies/policy-records';
import {
  instructionsPolicies,
  type Resolved,
  toolPolicyBlock,
} from '../policies/policy-resolver';
import { PrismaService } from '../prisma/prisma.service';
import {
  effectiveTool,
  publishedTool,
  type ToolRow,
  wirePreview,
} from '../tools/effective';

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
  /** Guidance left out of this tool's description by the cap (S13). */
  policyDropped: string[];
}

/** One project's `tools/list`, precomputed (D5, W8). */
export class ToolRegistry {
  readonly byName: Map<string, RegisteredTool>;
  private readonly ajv = new AjvJsonSchemaValidator();
  private readonly validators = new Map<string, ((value: unknown) => boolean) | null>();

  constructor(
    /** `Project.toolsVersion` (cursors use it: it decides membership and order). */
    readonly version: number,
    readonly tools: readonly RegisteredTool[],
    /** `Project.policyVersion`: guidance changes descriptions and instructions. */
    readonly policyVersion = 0,
    /** Workspace/project guidance for the MCP `instructions` (S13). */
    readonly instructionsPolicies: Resolved = { text: '', dropped: [] },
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

type Versions = { tools: number; policies: number };

const covers = (have: Versions, want: Versions) =>
  have.tools >= want.tools && have.policies >= want.policies;

/**
 * Per-project registries keyed by `Project.toolsVersion` and
 * `Project.policyVersion` (every tool or policy write bumps one). In memory,
 * LRU. A registry is tagged with the versions the caller read BEFORE loading:
 * a concurrent write can only make an entry look stale (rebuilt next time),
 * never make stale tools or policies look fresh.
 */
@Injectable()
export class ToolRegistryCache {
  private readonly entries = new Map<string, ToolRegistry>();
  private readonly building = new Map<
    string,
    { versions: Versions; promise: Promise<ToolRegistry> }
  >();

  constructor(private readonly prisma: PrismaService) {}

  async get(
    workspaceId: string,
    projectId: string,
    toolsVersion: number,
    policyVersion: number,
  ): Promise<ToolRegistry> {
    const want = { tools: toolsVersion, policies: policyVersion };
    const versionsOf = (r: ToolRegistry) => ({
      tools: r.version,
      policies: r.policyVersion,
    });
    const cached = this.entries.get(projectId);
    if (cached && covers(versionsOf(cached), want)) {
      this.entries.delete(projectId);
      this.entries.set(projectId, cached);
      return cached;
    }
    const pending = this.building.get(projectId);
    if (pending && covers(pending.versions, want)) return pending.promise;

    const promise = this.build(workspaceId, projectId, want).then((registry) => {
      const current = this.entries.get(projectId);
      if (!current || !covers(versionsOf(current), versionsOf(registry))) {
        this.entries.delete(projectId);
        this.entries.set(projectId, registry);
        while (this.entries.size > MAX_PROJECTS) {
          this.entries.delete(this.entries.keys().next().value!);
        }
      }
      return registry;
    });
    const entry = { versions: want, promise };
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
    versions: Versions,
  ): Promise<ToolRegistry> {
    const [rows, policies, responseHooks] = await Promise.all([
      this.prisma.tool.findMany({
        where: { workspaceId, projectId, enabled: true, removedFromSpecAt: null },
        select: toolSelect,
      }),
      loadGuidance(this.prisma, workspaceId, projectId),
      loadHooks(this.prisma, workspaceId, projectId, { phase: 'POST' }),
    ]);
    const tools = rows
      .map((row) => {
        const effective = effectiveTool(row as unknown as ToolRow);
        const facts = {
          id: row.id,
          canonicalName: row.canonicalName,
          tags: [...(effective.tags ?? [])],
          readOnly: READ_METHODS.includes(row.method.toUpperCase()),
        };
        const block = toolPolicyBlock(policies, facts);
        const published = publishedTool(
          effective,
          row.overrides as ToolOverrides | null,
          hasResponseHooks(responseHooks, projectId, facts),
        );
        return {
          ...facts,
          wire: wirePreview(published, block.text),
          qualityScore: row.qualityScore,
          policyDropped: block.dropped,
        };
      })
      .sort((a, b) =>
        a.wire.name < b.wire.name ? -1 : a.wire.name > b.wire.name ? 1 : 0,
      );
    return new ToolRegistry(
      versions.tools,
      tools,
      versions.policies,
      instructionsPolicies(policies),
    );
  }
}
