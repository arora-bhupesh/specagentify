import { Module } from '@nestjs/common';
import { ProjectsModule } from '../../projects/projects.module';
import { JobsModule } from '../jobs.module';
import { OperationsController } from './operations.controller';
import { OperationsService } from './operations.service';

@Module({
  imports: [JobsModule, ProjectsModule],
  controllers: [OperationsController],
  providers: [OperationsService],
})
export class OperationsModule {}
