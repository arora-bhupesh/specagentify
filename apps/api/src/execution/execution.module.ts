import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ExecutionCoreModule } from './execution-core.module';
import { ExecutionController } from './execution.controller';

@Module({
  imports: [ProjectsModule, ExecutionCoreModule],
  controllers: [ExecutionController],
  // The MCP server (S11) runs tools through this.
  exports: [ExecutionCoreModule],
})
export class ExecutionModule {}
