import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet } from 'jose';
import type { AppEnv } from '../config/env';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import {
  JWT_VERIFICATION_CONFIG,
  type JwtVerificationConfig,
  JwtVerifierService,
} from './jwt-verifier.service';

export function buildJwtVerificationConfig(env: {
  DISABLE_AUTH: boolean;
  SUPABASE_URL?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_JWT_AUDIENCE: string;
}): JwtVerificationConfig {
  if (env.SUPABASE_URL) {
    const issuer = `${env.SUPABASE_URL}/auth/v1`;
    return {
      mode: 'jwks',
      issuer,
      audience: env.SUPABASE_JWT_AUDIENCE,
      keys: createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
        timeoutDuration: 5_000,
        cooldownDuration: 30_000,
        cacheMaxAge: 10 * 60_000,
      }),
    };
  }
  if (env.SUPABASE_JWT_SECRET) {
    // Env validation forbids this branch in production.
    return {
      mode: 'hs256',
      secret: new TextEncoder().encode(env.SUPABASE_JWT_SECRET),
      audience: env.SUPABASE_JWT_AUDIENCE,
    };
  }
  return { mode: 'disabled' };
}

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtVerifierService,
    {
      provide: JWT_VERIFICATION_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnv, true>): JwtVerificationConfig =>
        buildJwtVerificationConfig({
          DISABLE_AUTH: config.get('DISABLE_AUTH', { infer: true }),
          SUPABASE_URL: config.get('SUPABASE_URL', { infer: true }),
          SUPABASE_JWT_SECRET: config.get('SUPABASE_JWT_SECRET', { infer: true }),
          SUPABASE_JWT_AUDIENCE: config.get('SUPABASE_JWT_AUDIENCE', { infer: true }),
        }),
    },
  ],
  exports: [JwtVerifierService],
})
export class AuthModule {}
