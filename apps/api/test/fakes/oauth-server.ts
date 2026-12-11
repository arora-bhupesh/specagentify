import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type TokenCall = {
  form: Record<string, string>;
  headers: IncomingHttpHeaders;
};

export type TokenReply = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
};

/**
 * A fake OAuth2 provider for integration tests (S08). Its token endpoint
 * behaves like a real one by default: client credentials checked, PKCE
 * verified, refresh tokens rotated. `override` scripts the next answers.
 * Tokens are distinctive so leak checks can search for them.
 */
export async function startOAuthServer(options: {
  clientId: string;
  clientSecret: string | null;
  redirectUri: string;
  expiresIn?: number;
}) {
  const calls: TokenCall[] = [];
  const issued: string[] = [];
  const codes = new Map<string, { challenge: string; redirectUri: string }>();
  const refreshTokens = new Set<string>();
  let expiresIn = options.expiresIn ?? 3600;
  let override: ((call: TokenCall) => TokenReply | undefined) | null = null;
  let delayMs = 0;

  const token = (kind: string) => {
    const value = `${kind}-SECRET-${randomBytes(9).toString('base64url')}`;
    issued.push(value);
    return value;
  };

  const clientOk = (call: TokenCall): boolean => {
    const basic = call.headers.authorization;
    if (basic?.startsWith('Basic ')) {
      const [id, secret] = Buffer.from(basic.slice(6), 'base64')
        .toString()
        .split(':')
        .map((part) => decodeURIComponent(part.replace(/\+/g, ' ')));
      return id === options.clientId && secret === options.clientSecret;
    }
    return (
      call.form.client_id === options.clientId &&
      (options.clientSecret === null ||
        call.form.client_secret === options.clientSecret)
    );
  };

  const provider = (call: TokenCall): TokenReply => {
    if (!clientOk(call)) return { status: 401, body: { error: 'invalid_client' } };
    const issue = (withRefresh: boolean): TokenReply => {
      const refresh = withRefresh ? token('rt') : undefined;
      if (refresh) refreshTokens.add(refresh);
      return {
        status: 200,
        body: {
          access_token: token('at'),
          token_type: 'Bearer',
          expires_in: expiresIn,
          ...(refresh ? { refresh_token: refresh } : {}),
          scope: 'read',
        },
      };
    };
    switch (call.form.grant_type) {
      case 'client_credentials':
        return issue(false);
      case 'authorization_code': {
        const code = codes.get(call.form.code ?? '');
        codes.delete(call.form.code ?? '');
        const verifier = call.form.code_verifier ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (
          !code ||
          code.challenge !== challenge ||
          code.redirectUri !== call.form.redirect_uri
        ) {
          return { status: 400, body: { error: 'invalid_grant' } };
        }
        return issue(true);
      }
      case 'refresh_token': {
        const old = call.form.refresh_token ?? '';
        if (!refreshTokens.delete(old)) {
          return {
            status: 400,
            body: {
              error: 'invalid_grant',
              error_description: 'unknown refresh token',
            },
          };
        }
        return issue(true);
      }
      default:
        return { status: 400, body: { error: 'unsupported_grant_type' } };
    }
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const call: TokenCall = {
        form: Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString())),
        headers: req.headers,
      };
      calls.push(call);
      const reply = override?.(call) ?? provider(call);
      setTimeout(() => {
        res
          .writeHead(reply.status, {
            'content-type': 'application/json',
            ...reply.headers,
          })
          .end(reply.body === undefined ? '' : JSON.stringify(reply.body));
      }, reply.delayMs ?? delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    port,
    calls,
    /** Every token value handed out (for leak checks). */
    issued,
    /** Registers the code a user "got" for this challenge. */
    grantCode(challenge: string, redirectUri: string): string {
      const code = `code-SECRET-${randomBytes(9).toString('base64url')}`;
      codes.set(code, { challenge, redirectUri });
      issued.push(code);
      return code;
    },
    /** Tokens as if a sign-in had happened (seed a connected state). */
    mint(): { access: string; refresh: string } {
      const refresh = token('rt');
      refreshTokens.add(refresh);
      return { access: token('at'), refresh };
    },
    /** Delay every answer (to overlap concurrent requests). */
    setDelay(ms: number) {
      delayMs = ms;
    },
    setExpiresIn(seconds: number) {
      expiresIn = seconds;
    },
    /** Return a reply to replace the provider's, or undefined to keep it. */
    override(fn: ((call: TokenCall) => TokenReply | undefined) | null) {
      override = fn;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type FakeOAuthServer = Awaited<ReturnType<typeof startOAuthServer>>;
