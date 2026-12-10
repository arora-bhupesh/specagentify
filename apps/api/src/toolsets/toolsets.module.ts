import { Module } from '@nestjs/common';
import { McpModule } from '../mcp/mcp.module';
import { ProjectsModule } from '../projects/projects.module';
import { ToolsetsController } from './toolsets.controller';
import { ToolsetsService } from './toolsets.service';

@Module({
  imports: [ProjectsModule, McpModule],
  controllers: [ToolsetsController],
  providers: [ToolsetsService],
})
export class ToolsetsModule {}
