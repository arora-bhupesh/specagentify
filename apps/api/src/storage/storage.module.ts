import { Module } from '@nestjs/common';
import { StorageController } from './storage.controller';
import { StorageCoreModule } from './storage-core.module';

@Module({
  imports: [StorageCoreModule],
  controllers: [StorageController],
})
export class StorageModule {}
