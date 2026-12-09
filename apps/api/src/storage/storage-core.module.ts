import { Module } from '@nestjs/common';
import { StorageService } from './storage.service';

/** Object storage access without HTTP routes (safe to load in the worker). */
@Module({
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageCoreModule {}
