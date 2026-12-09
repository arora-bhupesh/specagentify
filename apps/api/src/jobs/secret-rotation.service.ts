import { Injectable, Logger } from '@nestjs/common';
import { SecretBoxService } from '../common/crypto/secret-box.service';
import { PrismaService } from '../prisma/prisma.service';
import { profileAad } from '../upstream-auth/auth-resolver.service';

const BATCH = 200;

export interface RotationResult {
  resealed: number;
  failed: number;
}

/**
 * Re-seals stored secrets under the active key (SEC-DATA-03), so an old key
 * can be retired. Runs daily in the scheduler. Cross-tenant by nature, so
 * selection is raw SQL; each write is workspace-scoped and conditional on the
 * old ciphertext (a concurrent edit wins), and never touches `updatedAt` or
 * `version`. Rows that can't be opened are counted and skipped — the run
 * always ends (it pages by id).
 */
@Injectable()
export class SecretRotationService {
  private readonly logger = new Logger(SecretRotationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBoxService,
  ) {}

  async rotate(): Promise<RotationResult> {
    const activeKid = this.secretBox.activeKid;
    const result: RotationResult = { resealed: 0, failed: 0 };
    if (!activeKid) return result;
    let lastId = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      // SecretBox format: v.<kid>.<iv>.<tag>.<ciphertext>
      const rows = await this.prisma.$queryRaw<
        { id: string; workspaceId: string; secretSealed: string }[]
      >`
        SELECT "id", "workspaceId", "secretSealed" FROM "UpstreamAuthProfile"
        WHERE "secretSealed" IS NOT NULL
          AND split_part("secretSealed", '.', 2) <> ${activeKid}
          AND "id" > ${lastId}::uuid
        ORDER BY "id"
        LIMIT ${BATCH}`;
      for (const row of rows) {
        lastId = row.id;
        try {
          const aad = profileAad(row.id);
          const resealed = this.secretBox.seal(
            this.secretBox.open(row.secretSealed, aad),
            aad,
          );
          const changed = await this.prisma.$executeRaw`
            UPDATE "UpstreamAuthProfile" SET "secretSealed" = ${resealed}
            WHERE "id" = ${row.id}::uuid
              AND "workspaceId" = ${row.workspaceId}::uuid
              AND "secretSealed" = ${row.secretSealed}`;
          result.resealed += changed;
        } catch {
          result.failed += 1;
        }
      }
      if (rows.length < BATCH) break;
    }
    if (result.failed > 0) {
      this.logger.error(
        `${result.failed} credential(s) could not be re-sealed (key missing?)`,
      );
    }
    return result;
  }
}
