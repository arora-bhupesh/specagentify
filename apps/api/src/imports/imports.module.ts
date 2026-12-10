import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { ProjectsModule } from '../projects/projects.module';
import { StorageCoreModule } from '../storage/storage-core.module';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';
import { SpecLoaderService } from './spec-loader.service';

@Module({
  imports: [JobsModule, ProjectsModule, StorageCoreModule],
  controllers: [ImportsController],
  providers: [ImportsService, SpecLoaderService],
  exports: [ImportsService],
})
export class ImportsModule {}
