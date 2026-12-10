import { Module } from '@nestjs/common';
import { McpModule } from '../mcp/mcp.module';
import { ProjectsModule } from '../projects/projects.module';
import { PoliciesController } from './policies.controller';
import { PoliciesService } from './policies.service';

@Module({
  imports: [ProjectsModule, McpModule],
  controllers: [PoliciesController],
  providers: [PoliciesService],
})
export class PoliciesModule {}
