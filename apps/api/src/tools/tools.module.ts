import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ToolsController } from './tools.controller';
import { ToolsService } from './tools.service';

@Module({
  imports: [ProjectsModule],
  controllers: [ToolsController],
  providers: [ToolsService],
})
export class ToolsModule {}
