import { randomBytes } from 'node:crypto';
import { StaticKeyProvider } from '../common/crypto/key-provider';
import { SecretBoxService, secretAad } from '../common/crypto/secret-box.service';
import { MASK } from '../common/redaction';
import type { PrismaService } from '../prisma/prisma.service';
import {
  capPayload,
  type InvocationPayloads,
  InvocationRecorder,
  SEALED_KEY,
} from './invocation-recorder.service';

const ID = '11111111-1111-4111-8111-111111111111';
const box = new SecretBoxService(
  new StaticKeyProvider({ k1: randomBytes(32).toString('base64') }, 'k1'),
);
const recorder = (secretBox = box) =>
  new InvocationRecorder({} as PrismaService, secretBox);

const payloads = (
  settings: Partial<InvocationPayloads['settings']> = {},
  extra: Partial<InvocationPayloads> = {},
): InvocationPayloads => ({
  settings: {
    logPayloads: true,
    payloadCapKb: 64,
    redactPaths: [],
    encryptPayloads: false,
    ...settings,
  },
  args: { name: 'Rex', password: 'hunter22', 'X-Partner-Key': 'pk-123456' },
  output: { echo: 'hunter22 and secret-AAAAAAAA', owner: { email: 'a@b.example' } },
  secrets: ['secret-AAAAAAAA'],
  credentialNames: ['x-partner-key'],
  ...extra,
});

describe('InvocationRecorder.payloadColumns', () => {
  it('stores nothing when the project does not log payloads', () => {
    expect(recorder().payloadColumns(ID, payloads({ logPayloads: false }))).toEqual({});
  });

  it('redacts keys, credential names, paths, echoes and secrets', () => {
    const columns = recorder().payloadColumns(
      ID,
      payloads({ redactPaths: ['owner.email'] }),
    );
    expect(columns).toEqual({
      input: { name: 'Rex', password: MASK, 'X-Partner-Key': MASK },
      output: { echo: `${MASK} and ${MASK}`, owner: { email: MASK } },
      inputTruncated: false,
      outputTruncated: false,
    });
  });

  it('caps each side at the project limit', () => {
    const columns = recorder().payloadColumns(
      ID,
      payloads({ payloadCapKb: 1 }, { output: { text: 'x'.repeat(5_000) } }),
    );
    expect(columns.outputTruncated).toBe(true);
    expect(columns.output).toMatchObject({ truncated: true });
    expect(columns.inputTruncated).toBe(false);
  });

  it('seals payloads with a per-row, per-field AAD', () => {
    const columns = recorder().payloadColumns(ID, payloads({ encryptPayloads: true }));
    const sealed = (columns.input as Record<string, string>)[SEALED_KEY]!;
    expect(sealed).toMatch(/^v1\./);
    expect(
      JSON.parse(box.open(sealed, secretAad('ToolInvocation', ID, 'input'))),
    ).toEqual({
      name: 'Rex',
      password: MASK,
      'X-Partner-Key': MASK,
    });
    expect(() => box.open(sealed, secretAad('ToolInvocation', ID, 'output'))).toThrow();
  });

  it('drops payloads rather than storing them in clear when sealing fails', () => {
    const noKeys = new SecretBoxService(new StaticKeyProvider(undefined, null));
    expect(
      recorder(noKeys).payloadColumns(ID, payloads({ encryptPayloads: true })),
    ).toEqual({});
  });
});

describe('capPayload', () => {
  it('keeps small values and previews large ones without splitting characters', () => {
    expect(capPayload({ a: 1 }, 100)).toEqual({ json: { a: 1 }, truncated: false });
    const capped = capPayload('😀'.repeat(100), 64);
    expect(capped.truncated).toBe(true);
    const preview = (capped.json as { preview: string }).preview;
    expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(32);
    expect(preview).not.toContain('�');
  });
});
