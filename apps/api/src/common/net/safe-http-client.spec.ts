import { lookup as realLookup, type LookupAddress } from 'node:dns';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { EgressContext, EgressPolicy } from './egress-policy';
import { OutboundRequestError } from './outbound-error';
import {
  SafeHttpClient,
  type SafeHttpClientOptions,
  type SafeRequest,
} from './safe-http-client';

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;

type TestServer = {
  port: number;
  url: (path?: string) => string;
  close: () => Promise<void>;
};

const servers: TestServer[] = [];
const clients: SafeHttpClient[] = [];

async function startServer(handler: Handler): Promise<TestServer> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => handler(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const testServer: TestServer = {
    port,
    url: (path = '/') => `http://local.test:${port}${path}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  servers.push(testServer);
  return testServer;
}

/** Fake DNS: names used by tests; anything else must not be resolved. */
const FAKE_DNS: Record<string, LookupAddress[]> = {
  'local.test': [{ address: '127.0.0.1', family: 4 }],
  'rebind.test': [{ address: '10.0.0.5', family: 4 }],
  'mixed.test': [
    { address: '8.8.8.8', family: 4 },
    { address: '192.168.1.10', family: 4 },
  ],
  'metadata.test': [{ address: '169.254.169.254', family: 4 }],
};

const fakeLookup = ((
  hostname: string,
  options: { all?: boolean },
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => {
  const answers = FAKE_DNS[hostname];
  if (!answers) {
    callback(
      Object.assign(new Error(`unexpected DNS lookup ${hostname}`), {
        code: 'ENOTFOUND',
      }),
      [],
    );
    return;
  }
  callback(null, answers);
}) as unknown as typeof realLookup;

const allowAll: EgressPolicy = { assertAllowed: () => undefined };

function makeClient(
  overrides: Partial<SafeHttpClientOptions> = {},
  egress: EgressPolicy = allowAll,
): SafeHttpClient {
  const client = new SafeHttpClient(
    {
      allowPrivate: false,
      allowHttp: true,
      timeoutMs: 2_000,
      maxResponseBytes: 1024,
      maxRedirects: 3,
      userAgent: 'SpecAgentify/test',
      lookup: fakeLookup,
      ...overrides,
    },
    egress,
  );
  clients.push(client);
  return client;
}

/** Test servers listen on 127.0.0.1; let only that address through. */
const loopbackOnly = (ip: string): boolean => ip === '127.0.0.1';

const egress: EgressContext = { purpose: 'test' };

async function failureOf(client: SafeHttpClient, request: Omit<SafeRequest, 'egress'>) {
  try {
    await client.request({ egress, ...request });
  } catch (error) {
    expect(error).toBeInstanceOf(OutboundRequestError);
    return error as OutboundRequestError;
  }
  throw new Error('expected request to fail');
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('SafeHttpClient — destination rules (default policy)', () => {
  it.each([
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://0x7f.1/',
    'http://2130706433/',
    'http://10.0.0.1:8080/',
    'http://[fd00::1]/',
  ])('blocks literal internal address %s before connecting', async (url) => {
    expect((await failureOf(makeClient(), { url })).reason).toBe('BLOCKED_DESTINATION');
  });

  it('blocks a hostname that resolves to a private IP', async () => {
    const error = await failureOf(makeClient(), { url: 'http://rebind.test/' });
    expect(error.reason).toBe('BLOCKED_DESTINATION');
  });

  it('blocks when any DNS answer is private (mixed answers)', async () => {
    const error = await failureOf(makeClient(), { url: 'https://mixed.test/' });
    expect(error.reason).toBe('BLOCKED_DESTINATION');
  });

  it('blocks cloud metadata even when private targets are allowed', async () => {
    const client = makeClient({ allowPrivate: true });
    expect((await failureOf(client, { url: 'http://169.254.169.254/' })).reason).toBe(
      'BLOCKED_DESTINATION',
    );
    expect((await failureOf(client, { url: 'http://metadata.test/' })).reason).toBe(
      'BLOCKED_DESTINATION',
    );
  });

  it.each(['ftp://example.com/', 'file:///etc/passwd', 'gopher://example.com/'])(
    'refuses scheme %s',
    async (url) => {
      expect((await failureOf(makeClient(), { url })).reason).toBe(
        'SCHEME_NOT_ALLOWED',
      );
    },
  );

  it('refuses plain http when allowHttp is off', async () => {
    const client = makeClient({ allowHttp: false });
    expect((await failureOf(client, { url: 'http://example.com/' })).reason).toBe(
      'SCHEME_NOT_ALLOWED',
    );
  });

  it('refuses URLs with embedded credentials or garbage', async () => {
    const client = makeClient();
    expect(
      (await failureOf(client, { url: 'https://user:pass@example.com/' })).reason,
    ).toBe('INVALID_URL');
    expect((await failureOf(client, { url: 'not a url' })).reason).toBe('INVALID_URL');
  });
});

describe('SafeHttpClient — against a local server', () => {
  it('performs a request and sends the generic User-Agent', async () => {
    const server = await startServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({ ua: req.headers['user-agent'], host: req.headers.host }),
      );
    });
    const client = makeClient({ addressPolicy: loopbackOnly });
    const response = await client.request({
      url: server.url('/ping'),
      egress,
      headers: { Host: 'evil.internal' },
    });
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({
      ua: 'SpecAgentify/test',
      host: `local.test:${server.port}`,
    });
  });

  it('blocks a redirect to the metadata IP', async () => {
    const server = await startServer((_req, res) => {
      res
        .writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' })
        .end();
    });
    const client = makeClient({ addressPolicy: loopbackOnly });
    expect((await failureOf(client, { url: server.url() })).reason).toBe(
      'BLOCKED_DESTINATION',
    );
  });

  it('blocks a redirect to a hostname that resolves privately', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(307, { location: 'http://rebind.test/admin' }).end();
    });
    const client = makeClient({ addressPolicy: loopbackOnly });
    expect((await failureOf(client, { url: server.url() })).reason).toBe(
      'BLOCKED_DESTINATION',
    );
  });

  it('drops credentials on cross-origin redirects but keeps them same-origin', async () => {
    const target = await startServer((req, res) => {
      res.end(
        JSON.stringify({
          auth: req.headers.authorization ?? null,
          cookie: req.headers.cookie ?? null,
        }),
      );
    });
    const origin = await startServer((req, res) => {
      if (req.url === '/same') {
        res.writeHead(302, { location: '/echo' }).end();
      } else if (req.url === '/echo') {
        res.end(JSON.stringify({ auth: req.headers.authorization ?? null }));
      } else {
        res.writeHead(302, { location: `http://127.0.0.1:${target.port}/` }).end();
      }
    });
    const client = makeClient({ addressPolicy: loopbackOnly });
    const headers = { Authorization: 'Bearer upstream-secret', Cookie: 'sid=1' };

    const cross = await client.request({ url: origin.url('/cross'), egress, headers });
    expect(cross.json()).toEqual({ auth: null, cookie: null });

    const same = await client.request({ url: origin.url('/same'), egress, headers });
    expect(same.json()).toEqual({ auth: 'Bearer upstream-secret' });
  });

  it('drops custom credential headers on cross-origin redirects', async () => {
    const target = await startServer((req, res) => {
      res.end(JSON.stringify({ key: req.headers['x-api-key'] ?? null }));
    });
    const origin = await startServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${target.port}/` }).end();
    });
    const client = makeClient({ addressPolicy: loopbackOnly });
    const response = await client.request({
      url: origin.url('/cross'),
      egress,
      headers: { 'X-API-Key': 'upstream-secret' },
      sensitiveHeaders: ['X-API-Key'],
    });
    expect(response.json()).toEqual({ key: null });
  });

  it('stops redirect loops', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(302, { location: '/again' }).end();
    });
    const client = makeClient({ addressPolicy: loopbackOnly, maxRedirects: 2 });
    expect((await failureOf(client, { url: server.url() })).reason).toBe(
      'TOO_MANY_REDIRECTS',
    );
  });

  it('turns POST into GET without a body on 303', async () => {
    const server = await startServer((req, res, body) => {
      if (req.url === '/submit') {
        res.writeHead(303, { location: '/result' }).end();
        return;
      }
      res.end(JSON.stringify({ method: req.method, body }));
    });
    const client = makeClient({ addressPolicy: loopbackOnly });
    const response = await client.request({
      url: server.url('/submit'),
      method: 'POST',
      egress,
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    expect(response.json()).toEqual({ method: 'GET', body: '' });
    expect(response.redirects).toBe(1);
  });

  it('enforces the response size cap (declared and streamed)', async () => {
    const declared = await startServer((_req, res) => {
      res.writeHead(200, { 'content-length': '5000' }).end('x'.repeat(5000));
    });
    const streamed = await startServer((_req, res) => {
      res.write('x'.repeat(800));
      res.write('x'.repeat(800));
      res.end();
    });
    const client = makeClient({ addressPolicy: loopbackOnly, maxResponseBytes: 1024 });
    expect((await failureOf(client, { url: declared.url() })).reason).toBe(
      'RESPONSE_TOO_LARGE',
    );
    expect((await failureOf(client, { url: streamed.url() })).reason).toBe(
      'RESPONSE_TOO_LARGE',
    );
  });

  it('times out and keeps the query string out of the error', async () => {
    const server = await startServer(() => {
      /* never respond */
    });
    const client = makeClient({ addressPolicy: loopbackOnly, timeoutMs: 200 });
    const error = await failureOf(client, {
      url: server.url('/slow?token=SUPER_SECRET'),
    });
    expect(error.reason).toBe('TIMEOUT');
    expect(error.message).not.toContain('SUPER_SECRET');
  });

  it('consults the egress policy on every hop with the caller context', async () => {
    const target = await startServer((_req, res) => res.end('ok'));
    const origin = await startServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${target.port}/` }).end();
    });
    const seen: Array<{ host: string; context: EgressContext }> = [];
    const policy: EgressPolicy = {
      assertAllowed(url, context) {
        seen.push({ host: url.host, context });
        if (url.hostname === '127.0.0.1') {
          throw new OutboundRequestError('EGRESS_DENIED', url.host);
        }
      },
    };
    const client = makeClient({ addressPolicy: loopbackOnly }, policy);
    const context: EgressContext = {
      purpose: 'tool.call',
      workspaceId: 'w1',
      projectId: 'p1',
    };
    const error = await client
      .request({ url: origin.url(), egress: context })
      .catch((e: unknown) => e);
    expect((error as OutboundRequestError).reason).toBe('EGRESS_DENIED');
    expect(seen.map((entry) => entry.host)).toEqual([
      `local.test:${origin.port}`,
      `127.0.0.1:${target.port}`,
    ]);
    expect(seen[0]?.context).toEqual(context);
  });
});
