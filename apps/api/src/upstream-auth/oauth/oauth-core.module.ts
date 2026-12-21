import { Module } from '@nestjs/common';
import { NotificationsCoreModule } from '../../notifications/notifications-core.module';
import { AuthResolver } from '../auth-resolver.service';
import { OAuthRefreshService } from './oauth-refresh.service';
import { OAuthTokenService } from './oauth-token.service';

/**
 * Credentials without HTTP routes, so the worker (proactive refresh, live
 * evaluations) can import it without serving the API's controllers. Needs the global
 * `NetModule` and `AuditModule`.
 */
@Module({
  imports: [NotificationsCoreModule],
  providers: [OAuthTokenService, OAuthRefreshService, AuthResolver],
  exports: [OAuthTokenService, OAuthRefreshService, AuthResolver],
})
export class OAuthCoreModule {}
