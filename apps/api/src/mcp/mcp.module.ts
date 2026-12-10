import { Module } from '@nestjs/common';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { ExecutionModule } from '../execution/execution.module';
import { McpController } from './mcp.controller';
import { McpGuard } from './mcp.guard';
import { McpService } from './mcp.service';
import { ToolRegistryCache } from './tool-registry.cache';

@Module({
  imports: [ApiKeysModule, ExecutionModule],
  controllers: [McpController],
  providers: [McpService, McpGuard, ToolRegistryCache],
})
export class McpModule {}
