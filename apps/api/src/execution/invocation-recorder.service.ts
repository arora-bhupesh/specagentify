import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import type { ProjectSettings } from '@specagentify/shared';
import { SecretBoxService, secretAad } from '../common/crypto/secret-box.service';
import { redactPayload } from '../common/redaction';
import { PrismaService } from '../prisma/prisma.service';

/** Key that marks an encrypted payload stored in a JSON column. */
export const SEALED_KEY = '$sealed';

/** A JSON value capped at `maxBytes`; larger ones become `{ truncated, preview }`. */
export function capPayload(
  value: unknown,
  maxBytes: number,
): { json: Prisma.InputJsonValue; truncated: boolean } {
  const text = JSON.stringify(value ?? null);
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { json: (value ?? null) as Prisma.InputJsonValue, truncated: false };
  }
  // Characters, not bytes, for the preview: never cut a code point.
  let preview = '';
  let bytes = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char, 'utf8');
    if (bytes > maxBytes / 2) break;
    preview += char;
  }
  return { json: { truncated: true, preview }, truncated: true };
}

/** What a call produced, before the project's activity settings are applied. */
export interface InvocationPayloads {
  settings: Pick<
    ProjectSettings,
    'logPayloads' | 'payloadCapKb' | 'redactPaths' | 'encryptPayloads'
  >;
  args: unknown;
  /** Success output, or the failure details. */
  output: unknown;
  /** The call's credential values (already scrubbed upstream; scrubbed again). */
  secrets: readonly string[];
  /** Header/query names the credential used, masked like credential keys. */
  credentialNames: readonly string[];
}

type Row = Omit<
  Prisma.ToolInvocationUncheckedCreateInput,
  'input' | 'output' | 'inputTruncated' | 'outputTruncated'
> & { id: string };

/**
 * Writes one `ToolInvocation` per call. Payloads are stored only when the
 * project logs them: redacted (S12), capped, and optionally sealed with
 * SecretBox. Awaited, but a failure is only logged: recording never fails
 * the call.
 */
@Injectable()
export class InvocationRecorder {
  private readonly logger = new Logger(InvocationRecorder.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBoxService,
  ) {}

  async record(row: Row, payloads: InvocationPayloads): Promise<void> {
    try {
      await this.prisma.toolInvocation.create({
        data: { ...row, ...this.payloadColumns(row.id, payloads) },
      });
    } catch (error) {
      this.logger.warn(`Could not record tool invocation: ${(error as Error).message}`);
    }
  }

  /** The payload columns for a row (none when logging is off or sealing fails). */
  payloadColumns(
    id: string,
    payloads: InvocationPayloads,
  ): Partial<Prisma.ToolInvocationUncheckedCreateInput> {
    const { settings } = payloads;
    if (!settings.logPayloads) return {};
    const options = { keys: payloads.credentialNames, paths: settings.redactPaths };
    const input = redactPayload(payloads.args, { ...options, scrub: payloads.secrets });
    const output = redactPayload(payloads.output ?? null, {
      ...options,
      scrub: [...payloads.secrets, ...input.found],
    });
    const maxBytes = settings.payloadCapKb * 1024;
    const cappedInput = capPayload(input.value, maxBytes);
    const cappedOutput = capPayload(output.value, maxBytes);
    let stored = { input: cappedInput.json, output: cappedOutput.json };
    if (settings.encryptPayloads) {
      try {
        stored = {
          input: this.seal(id, 'input', cappedInput.json),
          output: this.seal(id, 'output', cappedOutput.json),
        };
      } catch (error) {
        this.logger.warn(
          `Payloads of invocation ${id} not stored: encryption failed (${(error as Error).message})`,
        );
        return {};
      }
    }
    return {
      ...stored,
      inputTruncated: cappedInput.truncated,
      outputTruncated: cappedOutput.truncated,
    };
  }

  private seal(
    id: string,
    field: 'input' | 'output',
    value: Prisma.InputJsonValue,
  ): Prisma.InputJsonValue {
    return {
      [SEALED_KEY]: this.secretBox.seal(
        JSON.stringify(value),
        secretAad('ToolInvocation', id, field),
      ),
    };
  }
}
