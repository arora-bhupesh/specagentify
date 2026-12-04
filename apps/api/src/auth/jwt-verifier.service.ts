import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthUser } from '@specagentify/shared';
import { authUserSchema } from '@specagentify/shared';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { AppEnv } from '../config/env';

type JwtPayload = {
  sub?: string;
  email?: string;
  user_metadata?: {
    display_name?: string;
    avatar_url?: string;
  };
};

@Injectable()
export class JwtVerifierService {
  private jwks: JWTVerifyGetKey | null = null;

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  async verifyBearerToken(token: string): Promise<AuthUser> {
    const supabaseUrl = this.config.get('SUPABASE_URL', { infer: true });
    const jwtSecret = this.config.get('SUPABASE_JWT_SECRET', { infer: true });

    if (!supabaseUrl && !jwtSecret) {
      throw new UnauthorizedException('Auth is not configured');
    }

    let payload: JwtPayload;
    try {
      if (supabaseUrl) {
        if (!this.jwks) {
          const jwksUrl = new URL('/auth/v1/.well-known/jwks.json', supabaseUrl);
          this.jwks = createRemoteJWKSet(jwksUrl);
        }
        const verified = await jwtVerify(token, this.jwks);
        payload = verified.payload as JwtPayload;
      } else if (jwtSecret) {
        const secret = new TextEncoder().encode(jwtSecret);
        const verified = await jwtVerify(token, secret);
        payload = verified.payload as JwtPayload;
      } else {
        throw new UnauthorizedException('Invalid token');
      }
    } catch {
      throw new UnauthorizedException('Invalid token');
    }

    const id = payload.sub;
    const email = payload.email;
    if (!id || !email) {
      throw new UnauthorizedException('Token missing required claims');
    }

    const user = authUserSchema.parse({
      id,
      email,
      displayName: payload.user_metadata?.display_name ?? null,
      avatarUrl: payload.user_metadata?.avatar_url ?? null,
    });
    return user;
  }
}
