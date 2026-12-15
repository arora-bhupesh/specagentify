import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  authProfileSchema,
  executionResultSchema,
  type ExecutionResult,
} from '@specagentify/shared';
import { AuditService } from '../../src/audit/audit.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { StaticKeyProvider } from '../../src/common/crypto/key-provider';
import { SecretBoxService } from '../../src/common/crypto/secret-box.service';
import { SafeHttpClient } from '../../src/common/net/safe-http-client';
import { SecretRotationService } from '../../src/jobs/secret-rotation.service';
import { errorResult } from '../../src/mcp/call-result.mapper';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ProjectEgressPolicy } from '../../src/projects/project-egress.policy';
import { OAuthRefreshService } from '../../src/upstream-auth/oauth/oauth-refresh.service';
import { OAuthTokenService } from '../../src/upstream-auth/oauth/oauth-token.service';
import { type FakeOAuthServer, startOAuthServer } from '../fakes/oauth-server';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

const CLIENT_SECRET = 'client-secret-KKKKKKKKKKKK';

/** What the upstream received (its echo is scrubbed in results). */
const received: string[] = [];

/** Upstream API that records and echoes the Authorization header. */
function startUpstream(): Promise<Server> {
  const server = createServer((req, res) => {
    received.push(req.headers.authorization ?? '');
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ authorization: req.headers.authorization ?? null }));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

describe('OAuth tokens on calls', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let tokens: OAuthTokenService;
  let fake: FakeOAuthServer;
  let upstream: Server;
  let owner: TestClient;
  let ws: string;
  const logged: string[] = [];
  const toolIds = new Map<string, string>();
  const tokenUrl = () => `http://localhost:${fake.port}/token`;

  /** A project with one `echo` tool calling the upstream. */
  const project = async (slug: string) => {
    const port = (upstream.address() as AddressInfo).port;
    const created = await owner
      .post('/projects')
      .send({
        name: slug,
        slug,
        environment: { name: 'prod', baseUrl: `http://127.0.0.1:${port}` },
      })
      .expect(201);
    const tool = await owner
      .post(`/projects/${slug}/tools/manual`)
      .send({ method: 'GET', path: '/echo', summary: 'Echo' })
      .expect(201);
    toolIds.set(slug, tool.body.id);
    return created.body.id as string;
  };
  const oauthProfile = async (
    slug: string,
    grant: 'client_credentials' | 'authorization_code',
    extra: Record<string, unknown> = {},
  ) => {
    const res = await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({
        name: `${slug} OAuth`,
        type: 'OAUTH2',
        secret: CLIENT_SECRET,
        config: {
          grant,
          tokenUrl: tokenUrl(),
          ...(grant === 'authorization_code'
            ? { authorizationUrl: `http://localhost:${fake.port}/authorize` }
            : {}),
          clientId: 'tokens-client',
          scopes: ['read'],
          ...extra,
        },
      })
      .expect(201);
    return res.body.id as string;
  };
  const run = async (slug: string): Promise<ExecutionResult> => {
    const res = await owner
      .post(`/projects/${slug}/tools/${toolIds.get(slug)}/execute`)
      .send({})
      .expect(200);
    return executionResultSchema.parse(res.body);
  };
  const state = (profileId: string) =>
    prisma.upstreamOAuthState.findFirstOrThrow({
      where: { workspaceId: ws, profileId },
    });
  const view = async (slug: string, profileId: string) => {
    const res = await owner.get(`/projects/${slug}/auth-profiles`).expect(200);
    return authProfileSchema.parse(
      (res.body.items as Array<{ id: string }>).find((p) => p.id === profileId),
    );
  };
  /** Seeds a connected authorization-code state with tokens the fake knows. */
  const connect = async (profileId: string, expiresInS: number) => {
    const minted = fake.mint();
    await prisma.upstreamOAuthState.updateMany({
      where: { workspaceId: ws, profileId },
      data: {
        ...tokens.tokenData(
          profileId,
          {
            accessToken: minted.access,
            refreshToken: minted.refresh,
            tokenType: 'Bearer',
            expiresIn: 3600,
            scope: 'read',
          },
          null,
        ),
        expiresAt: new Date(Date.now() + expiresInS * 1000),
        connectedAt: new Date(Date.now() - 3_600_000),
        lastRefreshedAt: new Date(Date.now() - 3_600_000),
      },
    });
    return minted;
  };
  const expire = (profileId: string) =>
    prisma.upstreamOAuthState.updateMany({
      where: { workspaceId: ws, profileId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
  const profileRow = (id: string) =>
    prisma.upstreamAuthProfile.findFirstOrThrow({ where: { id, workspaceId: ws } });

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    useHs256Auth();
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    fake = await startOAuthServer({
      clientId: 'tokens-client',
      clientSecret: CLIENT_SECRET,
      redirectUri: 'http://localhost:5173/oauth/callback',
    });
    upstream = await startUpstream();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    tokens = app.get(OAuthTokenService);
    owner = await clientFor(app, newUser('oauth-tokens-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
  });

  afterEach(() => {
    fake.override(null);
    fake.setDelay(0);
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    await new Promise((resolve) => upstream.close(resolve));
  });

  describe('client credentials', () => {
    let profileId: string;
    beforeAll(async () => {
      await project('cc');
      profileId = await oauthProfile('cc', 'client_credentials');
    });

    it('fetches on first use, caches, and fetches again after expiry', async () => {
      const before = fake.calls.length;
      const first = await run('cc');
      expect(first.ok).toBe(true);
      const sent = received.at(-1)!;
      expect(sent).toMatch(/^Bearer at-SECRET-/);
      // The result never shows the token: echoes are scrubbed, the request masked.
      expect((first.output as { authorization: string }).authorization).toBe('•••');
      expect(first.request?.headers.authorization).toBe('•••');
      expect(fake.calls.length).toBe(before + 1);
      const call = fake.calls.at(-1)!;
      expect(call.form).toMatchObject({
        grant_type: 'client_credentials',
        scope: 'read',
      });
      expect(call.headers.authorization).toMatch(/^Basic /);
      expect(call.form.client_secret).toBeUndefined();

      await run('cc');
      expect(received.at(-1)).toBe(sent);
      expect(fake.calls.length).toBe(before + 1);

      await expire(profileId);
      await run('cc');
      expect(received.at(-1)).not.toBe(sent);
      expect(fake.calls.length).toBe(before + 2);
      expect((await view('cc', profileId)).oauth).toMatchObject({
        status: 'CONNECTED',
        grant: 'client_credentials',
      });
    });

    it('stops at a refused client until Test succeeds, with a clear agent error', async () => {
      await expire(profileId);
      fake.override(() => ({
        status: 401,
        body: { error: 'invalid_client', error_description: `bad ${CLIENT_SECRET}` },
      }));
      const failed = await run('cc');
      expect(failed.ok).toBe(false);
      expect(failed.error).toMatchObject({
        code: 'UPSTREAM_AUTH_NOT_CONNECTED',
        message: 'The OAuth credential "cc OAuth" isn’t connected',
      });
      const mcp = errorResult(failed.error!, 10_000);
      const text = (mcp.content[0] as { text: string }).text;
      expect(text).toContain(
        'UPSTREAM_AUTH_NOT_CONNECTED: The OAuth credential "cc OAuth"',
      );
      expect(text).toContain('reconnect it on the project’s Credentials page');
      const shown = (await view('cc', profileId)).oauth!;
      expect(shown.status).toBe('ERROR');
      expect(shown.lastError).toBe('invalid_client: bad •••• (HTTP 401)');
      const audit = await prisma.auditEvent.findFirst({
        where: {
          workspaceId: ws,
          action: 'credential.oauth_refresh_failed',
          targetId: profileId,
        },
      });
      expect(audit).toMatchObject({ actorType: 'system', actorId: 'oauth-refresh' });
      expect(audit?.metadata).toMatchObject({
        grant: 'client_credentials',
        phase: 'fetch',
        error: 'invalid_client',
      });

      // Sticky: later calls don't hammer the token endpoint.
      const calls = fake.calls.length;
      expect((await run('cc')).error?.code).toBe('UPSTREAM_AUTH_NOT_CONNECTED');
      expect(fake.calls.length).toBe(calls);

      fake.override(null);
      const tested = await owner
        .post(`/projects/cc/auth-profiles/${profileId}/oauth/test`)
        .expect(200);
      expect(tested.body.oauth.status).toBe('CONNECTED');
      expect((await run('cc')).ok).toBe(true);
    });

    it('backs off after a transient failure and fails fast meanwhile', async () => {
      await expire(profileId);
      fake.override(() => ({
        status: 503,
        body: { error: 'temporarily_unavailable' },
      }));
      const failed = await run('cc');
      expect(failed.error?.code).toBe('UPSTREAM_AUTH_UNAVAILABLE');
      expect(failed.error?.details?.retryAfterMs).toBeGreaterThan(20_000);
      const calls = fake.calls.length;
      expect((await run('cc')).error?.code).toBe('UPSTREAM_AUTH_UNAVAILABLE');
      expect(fake.calls.length).toBe(calls);
      const row = await state(profileId);
      expect(row.failures).toBe(1);
      expect(row.status).toBe('CONNECTED');
      await prisma.upstreamOAuthState.updateMany({
        where: { workspaceId: ws, profileId },
        data: { retryAfter: null },
      });
    });

    it('does not follow token endpoint redirects', async () => {
      await expire(profileId);
      fake.override(() => ({
        status: 302,
        headers: { location: 'http://127.0.0.1:9/elsewhere' },
      }));
      expect((await run('cc')).error?.code).toBe('UPSTREAM_AUTH_NOT_CONNECTED');
      expect((await state(profileId)).lastError).toBe(
        'The token endpoint redirected; use its final URL',
      );
      fake.override(null);
      await owner
        .post(`/projects/cc/auth-profiles/${profileId}/oauth/test`)
        .expect(200);
    });

    it('needs the secret again to change the token URL, then starts over', async () => {
      const current = await view('cc', profileId);
      const moved = {
        ...current.config,
        tokenUrl: `http://127.0.0.1:${fake.port}/token`,
      };
      const refused = await owner
        .patch(`/projects/cc/auth-profiles/${profileId}`)
        .send({ version: current.version, config: moved });
      expect(refused.status).toBe(400);
      expect(refused.body.details.fieldErrors.secret[0]).toMatch(
        /Re-enter the client secret/,
      );
      const grant = await owner.patch(`/projects/cc/auth-profiles/${profileId}`).send({
        version: current.version,
        config: { ...current.config, grant: 'authorization_code' },
      });
      expect(grant.status).toBe(400);

      const ok = await owner
        .patch(`/projects/cc/auth-profiles/${profileId}`)
        .send({ version: current.version, config: moved, secret: CLIENT_SECRET })
        .expect(200);
      expect(ok.body.oauth.status).toBe('DISCONNECTED');
      expect((await state(profileId)).accessTokenSealed).toBeNull();
      expect((await run('cc')).ok).toBe(true);
    });

    it('reaches a token host outside the project allowlist, which tools still can’t', async () => {
      const projectId = (
        await prisma.project.findFirstOrThrow({
          where: { workspaceId: ws, slug: 'cc' },
        })
      ).id;
      await expect(
        app
          .get(ProjectEgressPolicy)
          .assertAllowed(new URL(`http://localhost:${fake.port}/`), {
            purpose: 'tool.call',
            workspaceId: ws,
            projectId,
          }),
      ).rejects.toMatchObject({ reason: 'EGRESS_DENIED' });
    });
  });

  describe('authorization code refresh', () => {
    let profileId: string;
    beforeAll(async () => {
      await project('ac');
      profileId = await oauthProfile('ac', 'authorization_code');
    });

    it('refreshes an expired token before the call and stores the rotated refresh token', async () => {
      const minted = await connect(profileId, -1);
      const result = await run('ac');
      expect(result.ok).toBe(true);
      const sent = received.at(-1)!;
      expect(sent).toMatch(/^Bearer at-SECRET-/);
      expect(sent).not.toContain(minted.access);
      const call = fake.calls.at(-1)!;
      expect(call.form).toMatchObject({
        grant_type: 'refresh_token',
        refresh_token: minted.refresh,
      });

      // Rotation: the old refresh token is dead at the fake; the next refresh works.
      await expire(profileId);
      expect((await run('ac')).ok).toBe(true);
      expect(fake.calls.at(-1)!.form.refresh_token).not.toBe(minted.refresh);
    });

    it('marks the connection for reconnecting when the refresh is refused', async () => {
      await connect(profileId, -1);
      fake.override((call) =>
        call.form.grant_type === 'refresh_token'
          ? {
              status: 400,
              body: { error: 'invalid_grant', error_description: 'Token revoked' },
            }
          : undefined,
      );
      const failed = await run('ac');
      expect(failed.error).toMatchObject({
        code: 'UPSTREAM_AUTH_NOT_CONNECTED',
        details: { credential: 'ac OAuth' },
      });
      const row = await state(profileId);
      expect(row).toMatchObject({
        status: 'ERROR',
        accessTokenSealed: null,
        refreshTokenSealed: null,
        lastError: 'invalid_grant: Token revoked (HTTP 400)',
      });
      const audit = await prisma.auditEvent.findFirst({
        where: {
          workspaceId: ws,
          action: 'credential.oauth_refresh_failed',
          targetId: profileId,
        },
      });
      expect(audit?.metadata).toMatchObject({
        phase: 'refresh',
        error: 'invalid_grant',
      });
    });

    it('makes one refresh for concurrent calls', async () => {
      await connect(profileId, -1);
      fake.setDelay(200);
      const before = fake.calls.length;
      const results = await Promise.all(Array.from({ length: 5 }, () => run('ac')));
      expect(results.every((r) => r.ok)).toBe(true);
      expect(fake.calls.length).toBe(before + 1);
    });

    it('makes one refresh across instances (lease), and a wipe beats an in-flight refresh', async () => {
      await connect(profileId, -1);
      const other = new OAuthTokenService(
        prisma,
        app.get(SecretBoxService),
        app.get(SafeHttpClient),
        app.get(AuditService),
        app.get(NotificationsService),
      );
      const row = await profileRow(profileId);
      fake.setDelay(300);
      const before = fake.calls.length;
      const [a, b] = await Promise.all([
        tokens.getAccessToken(row),
        other.getAccessToken(row),
      ]);
      expect(a).toBe(b);
      expect(fake.calls.length).toBe(before + 1);

      // Wipe while a refresh is in flight: the late result is discarded.
      await expire(profileId);
      const pending = tokens.getAccessToken(row);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await owner
        .post(`/projects/ac/auth-profiles/${profileId}/oauth/disconnect`)
        .expect(200);
      await expect(pending).rejects.toMatchObject({
        code: 'UPSTREAM_AUTH_NOT_CONNECTED',
      });
      expect(await state(profileId)).toMatchObject({
        status: 'DISCONNECTED',
        accessTokenSealed: null,
        refreshTokenSealed: null,
      });
    });

    it('refreshes tokens that expire soon from the scheduler', async () => {
      await connect(profileId, 8 * 60);
      const before = fake.calls.length;
      const result = await app
        .get(OAuthRefreshService)
        .refreshExpiring({ jitterMs: 0 });
      expect(result.refreshed).toBeGreaterThanOrEqual(1);
      expect(fake.calls.length).toBeGreaterThan(before);
      expect((await state(profileId)).expiresAt!.getTime()).toBeGreaterThan(
        Date.now() + 30 * 60_000,
      );
    });
  });

  it('stores tokens only sealed and never logs or records them', async () => {
    const rows = JSON.stringify(
      await prisma.upstreamOAuthState.findMany({ where: { workspaceId: ws } }),
    );
    const audits = JSON.stringify(
      await prisma.auditEvent.findMany({ where: { workspaceId: ws } }),
    );
    const activity = JSON.stringify(
      await prisma.toolInvocation.findMany({ where: { workspaceId: ws } }),
    );
    const views = JSON.stringify([
      (await owner.get('/projects/cc/auth-profiles').expect(200)).body,
      (await owner.get('/projects/ac/auth-profiles').expect(200)).body,
    ]);
    const all = [rows, audits, activity, views, logged.join('\n')];
    expect(fake.issued.length).toBeGreaterThan(5);
    for (const secret of [...fake.issued, CLIENT_SECRET]) {
      for (const text of all) expect(text).not.toContain(secret);
    }
  });

  it('re-seals tokens with a new key (rotation)', async () => {
    const profileId = (
      await prisma.upstreamAuthProfile.findFirstOrThrow({
        where: { workspaceId: ws, name: 'cc OAuth' },
      })
    ).id;
    await run('cc');
    const before = await state(profileId);
    expect(before.accessTokenSealed).not.toBeNull();
    const keys = JSON.parse(process.env.SECRETS_ENCRYPTION_KEYS!) as Record<
      string,
      string
    >;
    const box = new SecretBoxService(
      new StaticKeyProvider(
        { ...keys, next: randomBytes(32).toString('base64') },
        'next',
      ),
    );
    // Other files' rows (sealed with their own keys) may fail here: only
    // this file's rows are checked.
    await new SecretRotationService(prisma, box).rotate();
    const after = await state(profileId);
    expect(after.accessTokenSealed!.split('.')[1]).toBe('next');
    expect(
      box.open(after.accessTokenSealed!, `UpstreamOAuthState:${profileId}:access`),
    ).toBe(
      app
        .get(SecretBoxService)
        .open(before.accessTokenSealed!, `UpstreamOAuthState:${profileId}:access`),
    );
  });
});
