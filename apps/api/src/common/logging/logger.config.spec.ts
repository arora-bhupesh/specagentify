import { Writable } from 'node:stream';
import pino from 'pino';
import { buildLoggerParams, REDACT_PATHS } from './logger.config';

function capture(): { stream: Writable; output: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return { stream, output: () => chunks.join('') };
}

describe('logger redaction', () => {
  it('never writes credentials to the log stream', () => {
    const { stream, output } = capture();
    const logger = pino(
      { redact: { paths: REDACT_PATHS, censor: '[redacted]' } },
      stream,
    );

    logger.info(
      {
        req: {
          headers: {
            authorization: 'Bearer eyJ.secret.jwt',
            cookie: 'sb-access-token=abc',
            'x-api-key': 'sa_live_key',
            'idempotency-key': 'idem-123',
          },
        },
        body: { password: 'hunter2', nested: { token: 'tok-1' } },
        credential: { apiKey: 'sk_live_123', clientSecret: 'cs-1' },
      },
      'request',
    );

    const text = output();
    for (const secret of [
      'eyJ.secret.jwt',
      'sb-access-token',
      'sa_live_key',
      'idem-123',
      'hunter2',
      'tok-1',
      'sk_live_123',
      'cs-1',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[redacted]');
  });

  it('logs request paths without query strings', () => {
    const params = buildLoggerParams({ level: 'info' });
    const pinoHttp = params.pinoHttp as {
      serializers: { req: (req: unknown) => { url?: string } };
    };
    const serialized = pinoHttp.serializers.req({
      id: '1',
      method: 'GET',
      url: '/api/x?token=SECRET',
      headers: {},
    });
    expect(serialized.url).toBe('/api/x');
  });

  it('logs only the status code of responses', () => {
    const pinoHttp = buildLoggerParams({ level: 'info' }).pinoHttp as {
      serializers: { res: (res: unknown) => unknown };
    };
    expect(
      pinoHttp.serializers.res({ statusCode: 200, headers: { 'set-cookie': 'sid=1' } }),
    ).toEqual({ statusCode: 200 });
  });

  it('pretty-prints only when asked (development)', () => {
    const pretty = buildLoggerParams({ level: 'info', pretty: true }).pinoHttp as {
      transport?: { target: string };
    };
    const json = buildLoggerParams({ level: 'info', pretty: false }).pinoHttp as {
      transport?: unknown;
    };
    expect(pretty.transport?.target).toBe('pino-pretty');
    expect(json.transport).toBeUndefined();
  });
});
