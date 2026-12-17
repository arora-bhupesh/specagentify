import { Module } from '@nestjs/common';
import { OAuthCoreModule } from '../upstream-auth/oauth/oauth-core.module';
import { ExecutionService } from './execution.service';
import { InvocationRecorder } from './invocation-recorder.service';

/**
 * Running tools without HTTP routes. The worker has no auth guards, so it must
 * import this (live evaluations, S17) and never `ExecutionModule`.
 */
@Module({
  imports: [OAuthCoreModule],
  providers: [ExecutionService, InvocationRecorder],
  exports: [ExecutionService],
})
export class ExecutionCoreModule {}
