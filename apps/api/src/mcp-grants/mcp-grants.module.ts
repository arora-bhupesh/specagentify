import { Module } from '@nestjs/common';
import { McpGrantsController } from './mcp-grants.controller';
import { McpGrantsService } from './mcp-grants.service';

@Module({
  controllers: [McpGrantsController],
  providers: [McpGrantsService],
  // The MCP guard authenticates OAuth clients with it.
  exports: [McpGrantsService],
})
export class McpGrantsModule {}
