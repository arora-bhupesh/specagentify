import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { UpstreamAuthModule } from '../upstream-auth/upstream-auth.module';
import { ExecutionController } from './execution.controller';
import { ExecutionService } from './execution.service';
import { InvocationRecorder } from './invocation-recorder.service';

@Module({
  imports: [ProjectsModule, UpstreamAuthModule],
  controllers: [ExecutionController],
  providers: [ExecutionService, InvocationRecorder],
  // The MCP server (S11) runs tools through this.
  exports: [ExecutionService],
})
export class ExecutionModule {}
