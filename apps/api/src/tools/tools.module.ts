import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { UpstreamAuthModule } from '../upstream-auth/upstream-auth.module';
import { ToolsController } from './tools.controller';
import { ToolsService } from './tools.service';

@Module({
  imports: [ProjectsModule, UpstreamAuthModule],
  controllers: [ToolsController],
  providers: [ToolsService],
})
export class ToolsModule {}
