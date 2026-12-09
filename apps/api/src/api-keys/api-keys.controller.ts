import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  type ApiKeyView,
  type ApiKeyWhoami,
  type CreatedApiKey,
  createApiKeySchema,
  updateApiKeySchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import type { ApiKeyPrincipal } from '../auth/principal';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ApiKeyAuth, CurrentApiKey } from './api-key.guard';
import { ApiKeysService } from './api-keys.service';

/**
 * Key management for people. Create and rotate return the full key exactly
 * once: never `@Idempotent` (the stored replay would keep the key) and never
 * cached.
 */
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @RequirePermission('apikeys:manage:own')
  @Get()
  async list(
    @ActiveWorkspace() workspace: WorkspaceContext,
  ): Promise<{ items: ApiKeyView[] }> {
    return { items: await this.keys.list(workspace) };
  }

  @RequirePermission('apikeys:manage:own')
  @Header('Cache-Control', 'no-store')
  @Post()
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(createApiKeySchema))
    body: z.output<typeof createApiKeySchema>,
  ): Promise<CreatedApiKey> {
    return this.keys.create(workspace, body);
  }

  @RequirePermission('apikeys:manage:own')
  @Patch(':id')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateApiKeySchema))
    body: z.output<typeof updateApiKeySchema>,
  ): Promise<ApiKeyView> {
    return this.keys.update(workspace, id, body);
  }

  @RequirePermission('apikeys:manage:own')
  @Header('Cache-Control', 'no-store')
  @HttpCode(201)
  @Post(':id/rotate')
  rotate(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<CreatedApiKey> {
    return this.keys.rotate(workspace, id);
  }

  @RequirePermission('apikeys:manage:own')
  @HttpCode(200)
  @Post(':id/revoke')
  revoke(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<ApiKeyView> {
    return this.keys.revoke(workspace, id);
  }

  @RequirePermission('apikeys:manage:own')
  @HttpCode(204)
  @Delete(':id')
  remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<void> {
    return this.keys.remove(workspace, id);
  }
}

/** For agents: check a key works and see what it can reach. */
@Controller('agent')
export class AgentController {
  @ApiKeyAuth()
  @Get('whoami')
  whoami(@CurrentApiKey() key: ApiKeyPrincipal): ApiKeyWhoami {
    return {
      keyId: key.keyId,
      name: key.name,
      workspaceId: key.workspaceId,
      projects: key.projects,
      capabilities: key.capabilities as ApiKeyWhoami['capabilities'],
      expiresAt: key.expiresAt?.toISOString() ?? null,
    };
  }
}
