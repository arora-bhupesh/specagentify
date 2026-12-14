import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { AuthResolver } from './auth-resolver.service';
import { OAuthConnectionService } from './oauth/oauth-connection.service';
import { OAuthCoreModule } from './oauth/oauth-core.module';
import {
  OAuthCallbackController,
  OAuthProfileController,
} from './oauth/oauth.controller';
import { UpstreamAuthController } from './upstream-auth.controller';
import { UpstreamAuthService } from './upstream-auth.service';

@Module({
  imports: [ProjectsModule, WorkspacesModule, OAuthCoreModule],
  controllers: [
    UpstreamAuthController,
    OAuthProfileController,
    OAuthCallbackController,
  ],
  providers: [UpstreamAuthService, AuthResolver, OAuthConnectionService],
  // S09 resolves credentials for calls; tool detail shows which applies.
  exports: [AuthResolver],
})
export class UpstreamAuthModule {}
