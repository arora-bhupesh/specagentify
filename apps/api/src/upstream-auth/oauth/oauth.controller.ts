import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type AuthProfile,
  type AuthUser,
  type OAuthAuthorizeResponse,
  type OAuthCompleteInput,
  type OAuthCompleteResult,
  oauthCompleteSchema,
} from '@specagentify/shared';
import { CurrentPrincipal, CurrentUser } from '../../auth/current-user.decorator';
import type { Principal } from '../../auth/principal';
import { Authenticated, RequirePermission } from '../../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../../authz/workspace-context';
import { AppException } from '../../common/errors/app-exception';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { OAuthConnectionService } from './oauth-connection.service';

/** Connect, test and disconnect an OAuth2 credential of a project. */
@Controller('projects/:slug/auth-profiles/:profileId/oauth')
export class OAuthProfileController {
  constructor(private readonly oauth: OAuthConnectionService) {}

  @RequirePermission('credentials:write')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('authorize')
  @HttpCode(200)
  authorize(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('profileId') profileId: string,
  ): Promise<OAuthAuthorizeResponse> {
    return this.oauth.authorize(workspace, slug, profileId);
  }

  @RequirePermission('credentials:write')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('test')
  @HttpCode(200)
  test(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('profileId') profileId: string,
  ): Promise<AuthProfile> {
    return this.oauth.test(workspace, slug, profileId);
  }

  @RequirePermission('credentials:write')
  @Post('disconnect')
  @HttpCode(200)
  disconnect(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('profileId') profileId: string,
  ): Promise<AuthProfile> {
    return this.oauth.disconnect(workspace, slug, profileId);
  }
}

/**
 * The provider redirects to the web app (`/oauth/callback`); that page posts
 * the code here with the user's session, so the sign-in is bound to them.
 */
@Controller('oauth')
export class OAuthCallbackController {
  constructor(private readonly oauth: OAuthConnectionService) {}

  @Authenticated()
  @Get('redirect-uri')
  redirectUri(): { redirectUri: string } {
    return { redirectUri: this.oauth.redirectUri() };
  }

  @Authenticated()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('complete')
  @HttpCode(200)
  complete(
    @CurrentPrincipal() principal: Principal,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(oauthCompleteSchema)) body: OAuthCompleteInput,
  ): Promise<OAuthCompleteResult> {
    if (principal.kind !== 'user') throw new AppException('FORBIDDEN');
    return this.oauth.complete(principal, user, body);
  }
}
