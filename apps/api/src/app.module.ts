import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ActivityModule } from './activity/activity.module';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { McpGrantsModule } from './mcp-grants/mcp-grants.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AuditLogModule } from './audit/audit-log.module';
import { AuditModule } from './audit/audit.module';
import { ExecutionModule } from './execution/execution.module';
import { AuthModule } from './auth/auth.module';
import { AuthzGuard } from './authz/authz.guard';
import { AuthzModule } from './authz/authz.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { DemoModule } from './demo/demo.module';
import { HooksModule } from './hooks/hooks.module';
import { MembersModule } from './members/members.module';
import { PoliciesModule } from './policies/policies.module';
import { ToolsetsModule } from './toolsets/toolsets.module';
import { SupabaseAuthGuard } from './auth/supabase-auth.guard';
import { CryptoModule } from './common/crypto/crypto.module';
import { IdempotencyInterceptor } from './common/idempotency/idempotency.interceptor';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { AppLoggerModule } from './common/logging/logger.module';
import { NetModule } from './common/net/net.module';
import { RequestContextInterceptor } from './common/request-context/request-context.interceptor';
import { AppConfigModule } from './config/config.module';
import { HealthModule } from './health/health.module';
import type { AppEnv } from './config/env';
import { ImportsModule } from './imports/imports.module';
import { OperationsModule } from './jobs/operations/operations.module';
import { McpModule } from './mcp/mcp.module';
import { throttlers } from './mcp/mcp-throttle';
import { ObservabilityModule } from './observability/observability.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProjectsModule } from './projects/projects.module';
import { StorageModule } from './storage/storage.module';
import { EnrichmentModule } from './enrichment/enrichment.module';
import { EvalsModule } from './evals/evals.module';
import { ToolsModule } from './tools/tools.module';
import { UpstreamAuthModule } from './upstream-auth/upstream-auth.module';
import { WorkspacesModule } from './workspaces/workspaces.module';

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnv, true>) =>
        throttlers(config.get('MCP_RATE_LIMIT_PER_MINUTE', { infer: true })),
    }),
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
    OperationsModule,
    ImportsModule,
    ToolsModule,
    EnrichmentModule,
    EvalsModule,
    UpstreamAuthModule,
    ApiKeysModule,
    McpGrantsModule,
    NotificationsModule,
    ExecutionModule,
    McpModule,
    ActivityModule,
    DashboardModule,
    DemoModule,
    ToolsetsModule,
    PoliciesModule,
    HooksModule,
    MembersModule,
    AuditLogModule,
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
