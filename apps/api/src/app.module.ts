import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AuthzGuard } from './authz/authz.guard';
import { AuthzModule } from './authz/authz.module';
import { SupabaseAuthGuard } from './auth/supabase-auth.guard';
import { CryptoModule } from './common/crypto/crypto.module';
import { IdempotencyInterceptor } from './common/idempotency/idempotency.interceptor';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { buildLoggerParams } from './common/logging/logger.config';
import { NetModule } from './common/net/net.module';
import { RequestContextInterceptor } from './common/request-context/request-context.interceptor';
import { AppConfigModule } from './config/config.module';
import type { AppEnv } from './config/env';
import { HealthModule } from './health/health.module';
import { ObservabilityModule } from './observability/observability.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProjectsModule } from './projects/projects.module';
import { StorageModule } from './storage/storage.module';
import { WorkspacesModule } from './workspaces/workspaces.module';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnv, true>) =>
        buildLoggerParams({
          level: config.get('LOG_LEVEL', { infer: true }),
          pretty: config.get('NODE_ENV', { infer: true }) === 'development',
        }),
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    ObservabilityModule,
    PrismaModule,
    CryptoModule,
    NetModule,
    AuditModule,
    IdempotencyModule,
    AuthModule,
    AuthzModule,
    WorkspacesModule,
    ProjectsModule,
    HealthModule,
    StorageModule,
  ],
  providers: [
    // Guards run in order: rate limit, authentication, then authorization
    // (workspace membership + role permission; deny by default).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: SupabaseAuthGuard },
    { provide: APP_GUARD, useClass: AuthzGuard },
    // Interceptors: request context wraps everything, then idempotency.
    { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
