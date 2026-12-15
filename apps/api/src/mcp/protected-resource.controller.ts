import { Controller, Get, Header, Param } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Public } from '../auth/public.decorator';
import { AppException } from '../common/errors/app-exception';
import { type AppEnv, resolvePublicApiUrl } from '../config/env';
import { isMcpSlug, mcpResourceUrl } from './oauth-resource';

/** RFC 9728 Protected Resource Metadata. */
export type ProtectedResourceMetadata = {
  resource: string;
  authorization_servers: string[];
  bearer_methods_supported: string[];
  resource_name: string;
};

const notFound = () => new AppException('NOT_FOUND');

/**
 * Tells OAuth-capable MCP clients (S19) which authorization server to sign
 * in with. Answers for any well-formed slug without touching the database, so
 * it can't be used to learn which projects exist. Scopes are not advertised:
 * Supabase issues only standard scopes, and what a client may do is decided
 * on our consent screen.
 */
@Controller('.well-known/oauth-protected-resource/mcp')
@Public()
export class ProtectedResourceController {
  private readonly enabled: boolean;
  private readonly publicApiUrl: string;
  private readonly authorizationServer: string | undefined;

  constructor(config: ConfigService<AppEnv, true>) {
    this.enabled = config.get('MCP_OAUTH_ENABLED', { infer: true });
    this.publicApiUrl = resolvePublicApiUrl({
      PUBLIC_API_URL: config.get('PUBLIC_API_URL', { infer: true }),
      PORT: config.get('PORT', { infer: true }),
    });
    const supabase = config.get('SUPABASE_URL', { infer: true });
    this.authorizationServer = supabase ? `${supabase}/auth/v1` : undefined;
  }

  @Get(':projectSlug')
  @Header('Cache-Control', 'public, max-age=300')
  @Header('Access-Control-Allow-Origin', '*')
  project(@Param('projectSlug') projectSlug: string): ProtectedResourceMetadata {
    return this.metadata(projectSlug);
  }

  @Get(':projectSlug/:toolsetSlug')
  @Header('Cache-Control', 'public, max-age=300')
  @Header('Access-Control-Allow-Origin', '*')
  toolset(
    @Param('projectSlug') projectSlug: string,
    @Param('toolsetSlug') toolsetSlug: string,
  ): ProtectedResourceMetadata {
    if (!isMcpSlug(toolsetSlug)) throw notFound();
    return this.metadata(projectSlug, toolsetSlug);
  }

  private metadata(
    projectSlug: string,
    toolsetSlug?: string,
  ): ProtectedResourceMetadata {
    if (!this.enabled || !this.authorizationServer || !isMcpSlug(projectSlug)) {
      throw notFound();
    }
    return {
      resource: mcpResourceUrl(this.publicApiUrl, projectSlug, toolsetSlug),
      authorization_servers: [this.authorizationServer],
      bearer_methods_supported: ['header'],
      resource_name: 'SpecAgentify',
    };
  }
}
