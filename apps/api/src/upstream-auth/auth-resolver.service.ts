import { Injectable } from '@nestjs/common';
import type { UpstreamAuthProfile } from '@specagentify/database';
import type { CredentialRef } from '@specagentify/shared';
import { AppException } from '../common/errors/app-exception';
import {
  SecretBoxError,
  SecretBoxService,
  secretAad,
} from '../common/crypto/secret-box.service';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthTokenService } from './oauth/oauth-token.service';
import {
  type AuthConfig,
  credentialValues,
  type CredentialValues,
  pickProfile,
} from './credentials';

export interface CredentialTarget {
  workspaceId: string;
  projectId: string;
  toolId: string | null;
  environmentId: string | null;
}

export interface ResolvedCredential extends CredentialValues {
  profile: CredentialRef;
  /**
   * Every value that must never be shown: the secret and each header/query
   * value built from it. The executor scrubs these from upstream output.
   */
  secrets: string[];
}

export const profileAad = (id: string): string =>
  secretAad('UpstreamAuthProfile', id, 'secret');

/**
 * Decides which credential a call uses (S07) and, for S09, produces the
 * headers/query values. Fails closed: if the chosen profile's secret can't be
 * opened, it throws CREDENTIAL_UNAVAILABLE rather than falling back to a less
 * specific (possibly more powerful) credential.
 */
@Injectable()
export class AuthResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBoxService,
    private readonly oauth: OAuthTokenService,
  ) {}

  /** Which profile applies, without touching the secret. */
  async describe(target: CredentialTarget): Promise<CredentialRef | null> {
    return (await this.choose(target))?.ref ?? null;
  }

  async resolve(target: CredentialTarget): Promise<ResolvedCredential | null> {
    const chosen = await this.choose(target);
    if (!chosen) return null;
    let secret: string;
    try {
      secret =
        chosen.row.type === 'OAUTH2'
          ? await this.oauth.getAccessToken(chosen.row)
          : this.secretBox.open(chosen.row.secretSealed!, profileAad(chosen.row.id));
    } catch (error) {
      if (error instanceof SecretBoxError) {
        throw new AppException('CREDENTIAL_UNAVAILABLE', {
          details: { profileId: chosen.row.id, reason: error.reason },
          cause: error,
        });
      }
      throw error;
    }
    const auth = { type: chosen.row.type, config: chosen.row.config } as AuthConfig;
    const values = credentialValues(auth, secret);
    return {
      profile: chosen.ref,
      ...values,
      secrets: [
        secret,
        ...Object.values(values.headers),
        ...Object.values(values.query),
      ],
    };
  }

  private async choose(
    target: CredentialTarget,
  ): Promise<{ row: UpstreamAuthProfile; ref: CredentialRef } | null> {
    const rows = await this.prisma.upstreamAuthProfile.findMany({
      where: {
        workspaceId: target.workspaceId,
        projectId: target.projectId,
        isActive: true,
        AND: [
          {
            OR: [
              { toolId: null },
              ...(target.toolId ? [{ toolId: target.toolId }] : []),
            ],
          },
          { OR: [{ secretSealed: { not: null } }, { type: 'OAUTH2' }] },
        ],
      },
    });
    const picked = pickProfile(
      rows.map((row) => ({
        ...row,
        hasSecret: row.secretSealed !== null || row.type === 'OAUTH2',
      })),
      { toolId: target.toolId, environmentId: target.environmentId },
    );
    if (!picked) return null;
    const row = picked.profile;
    return {
      row,
      ref: { id: row.id, name: row.name, type: row.type, scope: picked.scope },
    };
  }
}
