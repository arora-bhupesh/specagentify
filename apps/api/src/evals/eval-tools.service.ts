import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { stableStringify } from '@specagentify/tool-engine';
import { AppException } from '../common/errors/app-exception';
import { buildInstructions } from '../mcp/instructions.builder';
import { ToolRegistryCache } from '../mcp/tool-registry.cache';
import { parseStoredRules, servedTools } from '../mcp/toolset-scope';
import { PrismaService } from '../prisma/prisma.service';
import { projectNotFound } from '../projects/project-access.service';
import { type EvalTool, toEvalTool } from './eval-tool';

const INTRO =
  'You are an assistant helping a user through the connected tools. Use a tool when ' +
  'the request needs one. Reply to the user when you are done, when you need ' +
  'something from them, or when no tool fits.';

/** What the model under test gets: the same tools and instructions as MCP. */
export interface EvalSetup {
  toolset: { id: string; name: string } | null;
  tools: EvalTool[];
  system: string;
  /** Changes when anything the model sees changes. */
  fingerprint: string;
}

@Injectable()
export class EvalTools {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ToolRegistryCache,
  ) {}

  async load(
    workspaceId: string,
    projectId: string,
    toolsetId: string | null,
  ): Promise<EvalSetup> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
      select: {
        name: true,
        description: true,
        toolsVersion: true,
        policyVersion: true,
      },
    });
    if (!project) throw projectNotFound();
    const toolset = toolsetId
      ? await this.prisma.toolset.findFirst({
          where: { id: toolsetId, workspaceId, projectId },
          select: {
            id: true,
            name: true,
            instructions: true,
            rules: true,
            tools: { select: { toolId: true } },
          },
        })
      : null;
    if (toolsetId && !toolset) {
      throw new AppException('NOT_FOUND', { message: 'Toolset not found' });
    }
    const registry = await this.registry.get(
      workspaceId,
      projectId,
      project.toolsVersion,
      project.policyVersion,
    );
    const tools = servedTools(
      registry,
      toolset
        ? {
            rules: parseStoredRules(toolset.rules).rules,
            pickIds: toolset.tools.map((tool) => tool.toolId),
          }
        : undefined,
    ).map(toEvalTool);
    const instructions = buildInstructions({
      projectName: project.name,
      projectDescription: project.description,
      capabilities: ['mcp:tools:list', 'mcp:tools:call:read', 'mcp:tools:call:write'],
      policies: registry.instructionsPolicies.text,
      ...(toolset ? { toolset } : {}),
    });
    const system = `${INTRO}\n\n${instructions}`;
    const seen = tools.map((t) => [t.name, t.description, t.inputSchema]);
    return {
      toolset: toolset ? { id: toolset.id, name: toolset.name } : null,
      tools,
      system,
      fingerprint: createHash('sha256')
        .update(stableStringify([system, seen]))
        .digest('hex'),
    };
  }
}
