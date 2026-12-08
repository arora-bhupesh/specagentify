import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@specagentify/database';
import { tenantGuardExtension } from './tenant-guard.extension';

/**
 * The application's Prisma client, with the tenant guard applied to every
 * query (including interactive transactions).
 *
 * `$extends` returns a proxy over this instance, so returning it from the
 * constructor keeps the class as the Nest injection token and its lifecycle
 * hooks, while every model call goes through the extension.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    super();
    return this.$extends(tenantGuardExtension) as unknown as PrismaService;
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
