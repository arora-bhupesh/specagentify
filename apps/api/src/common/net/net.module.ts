import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../config/env';
import {
  EGRESS_POLICY,
  type EgressPolicy,
  NoAdditionalEgressPolicy,
} from './egress-policy';
import { SafeHttpClient } from './safe-http-client';

@Global()
@Module({
  providers: [
    { provide: EGRESS_POLICY, useClass: NoAdditionalEgressPolicy },
    {
      provide: SafeHttpClient,
      inject: [ConfigService, EGRESS_POLICY],
      useFactory: (
        config: ConfigService<AppEnv, true>,
        egress: EgressPolicy,
      ): SafeHttpClient =>
        new SafeHttpClient(
          {
            allowPrivate: config.get('OUTBOUND_ALLOW_PRIVATE', { infer: true }),
            allowHttp: config.get('NODE_ENV', { infer: true }) !== 'production',
            timeoutMs: config.get('OUTBOUND_TIMEOUT_MS', { infer: true }),
            maxResponseBytes: config.get('OUTBOUND_MAX_RESPONSE_BYTES', {
              infer: true,
            }),
            maxRedirects: config.get('OUTBOUND_MAX_REDIRECTS', { infer: true }),
            userAgent: `SpecAgentify/${config.get('APP_VERSION', { infer: true })}`,
          },
          egress,
        ),
    },
  ],
  exports: [SafeHttpClient, EGRESS_POLICY],
})
export class NetModule implements OnApplicationShutdown {
  constructor(@Inject(SafeHttpClient) private readonly client: SafeHttpClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}
