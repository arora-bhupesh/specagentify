import { Module } from '@nestjs/common';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { McpGrantsModule } from '../mcp-grants/mcp-grants.module';
import { ExecutionModule } from '../execution/execution.module';
import { ProjectsModule } from '../projects/projects.module';
import { McpController } from './mcp.controller';
import { McpGuard } from './mcp.guard';
import { McpSelfTestController } from './mcp-self-test.controller';
import { McpSelfTestService } from './mcp-self-test.service';
import { McpService } from './mcp.service';
import { ProtectedResourceController } from './protected-resource.controller';
import { ToolRegistryCache } from './tool-registry.cache';

@Module({
  imports: [
    AuthModule,
    ApiKeysModule,
    McpGrantsModule,
    ExecutionModule,
    ProjectsModule,
  ],
  controllers: [McpController, McpSelfTestController, ProtectedResourceController],
  providers: [McpService, McpGuard, ToolRegistryCache, McpSelfTestService],
  /** One registry cache per process: toolsets (S20) count from it too. */
  exports: [ToolRegistryCache],
})
export class McpModule {}
