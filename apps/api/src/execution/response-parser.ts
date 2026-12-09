import { gunzipSync } from 'node:zlib';

export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const PREVIEW_CHARS = 2048;

export class DecompressedTooLargeError extends Error {
  constructor() {
    super('Decompressed response exceeds the size limit');
    this.name = 'DecompressedTooLargeError';
  }
}

export type ParsedBody =
  | { kind: 'empty' }
  | { kind: 'json'; value: unknown; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'binary'; contentType: string; bytes: number };

function headerValue(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

/** gzip is the only encoding we ask for; it's inflated with a hard cap. */
export function decodeBody(
  body: Buffer,
  contentEncoding: string | string[] | undefined,
): { body: Buffer; encoded: boolean } {
  const encoding = headerValue(contentEncoding).trim().toLowerCase();
  if (!encoding || encoding === 'identity') return { body, encoded: false };
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    try {
      return {
        body: gunzipSync(body, { maxOutputLength: MAX_RESPONSE_BYTES }),
        encoded: false,
      };
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
        throw new DecompressedTooLargeError();
      }
      // Corrupt gzip: report the raw bytes as binary.
      return { body, encoded: true };
    }
  }
  return { body, encoded: true };
}

function charsetOf(contentType: string): string {
  const match = /charset\s*=\s*"?([\w-]+)"?/i.exec(contentType);
  return match?.[1]?.toLowerCase() ?? 'utf-8';
}

function decodeText(body: Buffer, contentType: string): string {
  try {
    return new TextDecoder(charsetOf(contentType)).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

function hasControlBytes(bytes: Buffer): boolean {
  return bytes.some((b) => b <= 0x08 || (b >= 0x0e && b <= 0x1f));
}

const JSON_TYPE = /^application\/([\w.+-]+\+)?json\b|^text\/json\b/i;
const TEXT_TYPE =
  /^text\/|^application\/([\w.+-]+\+)?xml\b|^application\/(javascript|x-www-form-urlencoded)\b/i;

/** JSON when declared (falling back to text when invalid), text, or binary metadata. */
export function parseBody(
  method: string,
  status: number,
  headers: Record<string, string | string[] | undefined>,
  raw: Buffer,
): ParsedBody {
  if (method === 'HEAD' || status === 204 || status === 304) return { kind: 'empty' };
  const contentType = headerValue(headers['content-type']);
  const { body, encoded } = decodeBody(raw, headers['content-encoding']);
  if (body.length === 0) return { kind: 'empty' };
  if (encoded) {
    return {
      kind: 'binary',
      contentType: contentType || 'application/octet-stream',
      bytes: body.length,
    };
  }
  if (JSON_TYPE.test(contentType)) {
    const text = decodeText(body, contentType);
    try {
      return { kind: 'json', value: JSON.parse(text) as unknown, text };
    } catch {
      return { kind: 'text', text };
    }
  }
  if (TEXT_TYPE.test(contentType) || contentType === '') {
    const text = decodeText(body, contentType);
    // Untyped bodies containing control bytes are binary.
    if (contentType === '' && hasControlBytes(body.subarray(0, 512))) {
      return {
        kind: 'binary',
        contentType: 'application/octet-stream',
        bytes: body.length,
      };
    }
    return { kind: 'text', text };
  }
  return { kind: 'binary', contentType, bytes: body.length };
}

/** The body as tool output: JSON value, text, binary metadata or null. */
export function outputOf(parsed: ParsedBody): unknown {
  switch (parsed.kind) {
    case 'empty':
      return null;
    case 'json':
      return parsed.value;
    case 'text':
      return parsed.text;
    case 'binary':
      return { binary: true, contentType: parsed.contentType, bytes: parsed.bytes };
  }
}

/** First 2 KB of an error body, cut on a code-point boundary. */
export function previewOf(parsed: ParsedBody): string | undefined {
  if (parsed.kind !== 'json' && parsed.kind !== 'text') return undefined;
  const chars = Array.from(parsed.text);
  return chars.length > PREVIEW_CHARS
    ? `${chars.slice(0, PREVIEW_CHARS).join('')}…`
    : parsed.text;
}
