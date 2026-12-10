import { Module } from '@nestjs/common';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { ExecutionModule } from '../execution/execution.module';
import { ProjectsModule } from '../projects/projects.module';
import { McpController } from './mcp.controller';
import { McpGuard } from './mcp.guard';
import { McpSelfTestController } from './mcp-self-test.controller';
import { McpSelfTestService } from './mcp-self-test.service';
import { McpService } from './mcp.service';
import { ToolRegistryCache } from './tool-registry.cache';

@Module({
  imports: [ApiKeysModule, ExecutionModule, ProjectsModule],
  controllers: [McpController, McpSelfTestController],
  providers: [McpService, McpGuard, ToolRegistryCache, McpSelfTestService],
})
export class McpModule {}
