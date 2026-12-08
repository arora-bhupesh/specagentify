import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppEnv, resolveActiveKid } from '../../config/env';
import { KEY_PROVIDER, type KeyProvider, StaticKeyProvider } from './key-provider';
import { SecretBoxService } from './secret-box.service';

@Global()
@Module({
  providers: [
    {
      provide: KEY_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnv, true>): KeyProvider => {
        const env = {
          SECRETS_ENCRYPTION_KEYS: config.get('SECRETS_ENCRYPTION_KEYS', {
            infer: true,
          }),
          SECRETS_ACTIVE_KID: config.get('SECRETS_ACTIVE_KID', { infer: true }),
        };
        return new StaticKeyProvider(
          env.SECRETS_ENCRYPTION_KEYS,
          resolveActiveKid(env) ?? null,
        );
      },
    },
    SecretBoxService,
  ],
  exports: [SecretBoxService],
})
export class CryptoModule {}
