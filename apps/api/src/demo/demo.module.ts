import { Module } from '@nestjs/common';
import { ImportsModule } from '../imports/imports.module';
import { ProjectsModule } from '../projects/projects.module';
import { DemoProjectController } from './demo-project.controller';
import { DemoProjectService } from './demo-project.service';
import { DemoStore } from './demo-store';
import { DemoUpstreamController } from './demo-upstream.controller';

@Module({
  imports: [ProjectsModule, ImportsModule],
  controllers: [DemoUpstreamController, DemoProjectController],
  providers: [DemoProjectService, { provide: DemoStore, useValue: new DemoStore() }],
})
export class DemoModule {}
