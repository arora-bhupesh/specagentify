import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';

/** Route discovery for the inventory test; the guard is registered in AppModule. */
@Module({ imports: [DiscoveryModule] })
export class AuthzModule {}
