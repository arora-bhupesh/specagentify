import { Module } from '@nestjs/common';
import { OAuthRefreshService } from './oauth-refresh.service';
import { OAuthTokenService } from './oauth-token.service';

/**
 * Token handling without HTTP routes, so the worker (proactive refresh) can
 * import it without serving the API's controllers. Needs the global
 * `NetModule` and `AuditModule`.
 */
@Module({
  providers: [OAuthTokenService, OAuthRefreshService],
  exports: [OAuthTokenService, OAuthRefreshService],
})
export class OAuthCoreModule {}
