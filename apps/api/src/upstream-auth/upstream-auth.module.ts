import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { AuthResolver } from './auth-resolver.service';
import { UpstreamAuthController } from './upstream-auth.controller';
import { UpstreamAuthService } from './upstream-auth.service';

@Module({
  imports: [ProjectsModule],
  controllers: [UpstreamAuthController],
  providers: [UpstreamAuthService, AuthResolver],
  // S09 resolves credentials for calls; tool detail shows which applies.
  exports: [AuthResolver],
})
export class UpstreamAuthModule {}
