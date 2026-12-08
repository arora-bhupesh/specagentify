import { Module } from '@nestjs/common';
import { EnvironmentsController } from './environments.controller';
import { EnvironmentsService } from './environments.service';
import { ProjectAccessService } from './project-access.service';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

@Module({
  controllers: [ProjectsController, EnvironmentsController],
  providers: [ProjectAccessService, ProjectsService, EnvironmentsService],
  // Later modules load projects only through ProjectAccessService.
  exports: [ProjectAccessService],
})
export class ProjectsModule {}
