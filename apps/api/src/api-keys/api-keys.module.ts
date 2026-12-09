import { Module } from '@nestjs/common';
import { ApiKeyAuthService } from './api-key-auth.service';
import { ApiKeyGuard } from './api-key.guard';
import { AgentController, ApiKeysController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';

@Module({
  controllers: [ApiKeysController, AgentController],
  providers: [ApiKeysService, ApiKeyAuthService, ApiKeyGuard],
  // The MCP server (S11) authenticates agents with these.
  exports: [ApiKeyAuthService, ApiKeyGuard],
})
export class ApiKeysModule {}
