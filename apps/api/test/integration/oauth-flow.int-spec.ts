import type { NestExpressApplication } from '@nestjs/platform-express';
import { authProfileSchema } from '@specagentify/shared';
import { PrismaService } from '../../src/prisma/prisma.service';
import { type FakeOAuthServer, startOAuthServer } from '../fakes/oauth-server';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

/**
 * S08 sign-in (authorization code + PKCE). `/oauth/complete` is throttled at
 * 10/min, so this file stays under it.
 */
describe('OAuth sign-in flow', () => {
  const slug = 'oauth-flow';
  const redirectUri = 'http://localhost:5173/oauth/callback';
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fake: FakeOAuthServer;
  let owner: TestClient;
  let editor: TestClient;
  let ws: string;
  let profileId: string;

  const profiles = async () => {
    const res = await owner.get(`/projects/${slug}/auth-profiles`).expect(200);
    return (res.body.items as unknown[]).map((item) => authProfileSchema.parse(item));
  };
  const statusOf = async () =>
    (await profiles()).find((p) => p.id === profileId)!.oauth!;

  /** Starts a sign-in and returns the state and the code the user "got". */
  const signIn = async (client: TestClient = owner) => {
    const res = await client
      .post(`/projects/${slug}/auth-profiles/${profileId}/oauth/authorize`)
      .expect(200);
    const url = new URL(res.body.authorizationUrl as string);
    const state = url.searchParams.get('state')!;
    const code = fake.grantCode(url.searchParams.get('code_challenge')!, redirectUri);
    return { url, state, code, body: res.body };
  };
  const complete = (client: TestClient, body: object) =>
    client.post('/oauth/complete', null).send(body);

  beforeAll(async () => {
    useHs256Auth();
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    fake = await startOAuthServer({
      clientId: 'flow-client',
      clientSecret: null,
      redirectUri,
    });
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('oauth-flow-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const editorUser = newUser('oauth-flow-admin');
    editor = await clientFor(app, editorUser, ws);
    await editor.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: editorUser.id, role: 'ADMIN' },
    });
    await owner
      .post('/projects')
      .send({
        name: 'OAuth flow',
        slug,
        environment: { name: 'prod', baseUrl: 'http://127.0.0.1:9' },
      })
      .expect(201);
    const created = await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({
        name: 'Provider',
        type: 'OAUTH2',
        config: {
          grant: 'authorization_code',
          // localhost, while the project's environment is 127.0.0.1: token
          // requests don't depend on the project allowlist.
          tokenUrl: `http://localhost:${fake.port}/token`,
          authorizationUrl: `http://localhost:${fake.port}/authorize?prompt=consent`,
          clientId: 'flow-client',
          scopes: ['read'],
        },
      })
      .expect(201);
    profileId = created.body.id;
    expect(created.body.oauth).toMatchObject({
      grant: 'authorization_code',
      status: 'DISCONNECTED',
    });
    expect(created.body.hasSecret).toBe(false);
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
  });

  it('shows the redirect URI to register', async () => {
    const res = await owner.get('/oauth/redirect-uri', null).expect(200);
    expect(res.body).toEqual({ redirectUri });
  });

  it('builds an S256 sign-in URL and binds the state to the person who started it', async () => {
    const { url, state, code, body } = await signIn();
    expect(body.redirectUri).toBe(redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await statusOf()).status).toBe('PENDING');
    // Only the hash is stored.
    const stored = await prisma.oAuthAuthorizationRequest.findMany({
      where: { workspaceId: ws },
    });
    expect(JSON.stringify(stored)).not.toContain(state);

    // Someone else posting the state is refused, and nothing is used up…
    const stolen = await complete(editor, { state, code });
    expect(stolen.status).toBe(400);
    expect(stolen.body.code).toBe('OAUTH_STATE_INVALID');
    // …so the owner still connects (the fake verified the PKCE verifier).
    const done = await complete(owner, { state, code }).expect(200);
    expect(done.body).toEqual({
      workspaceId: ws,
      projectSlug: slug,
      profileId,
      status: 'CONNECTED',
      error: null,
    });
    const exchange = fake.calls.at(-1)!;
    expect(exchange.form).toMatchObject({
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      client_id: 'flow-client',
    });
    expect(exchange.form.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await statusOf()).toMatchObject({
      status: 'CONNECTED',
      scopeGranted: 'read',
      lastError: null,
    });
    const audit = await prisma.auditEvent.findFirst({
      where: {
        workspaceId: ws,
        action: 'credential.oauth_connected',
        targetId: profileId,
      },
    });
    expect(audit?.actorId).toBe(owner.user.id);

    // Single use.
    const again = await complete(owner, { state, code });
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('OAUTH_STATE_INVALID');
  });

  it('refuses expired sign-ins and ones started before a settings change', async () => {
    const expired = await signIn();
    await prisma.oAuthAuthorizationRequest.updateMany({
      where: { workspaceId: ws, consumedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (await complete(owner, { state: expired.state, code: expired.code })).body.code,
    ).toBe('OAUTH_STATE_INVALID');

    const changed = await signIn();
    const [current] = await profiles();
    await owner
      .patch(`/projects/${slug}/auth-profiles/${profileId}`)
      .send({
        version: current!.version,
        config: { ...current!.config, scopes: ['read', 'write'] },
      })
      .expect(200);
    // A connection setting changed: tokens are wiped.
    expect((await statusOf()).status).not.toBe('CONNECTED');
    const state = await prisma.upstreamOAuthState.findFirst({
      where: { workspaceId: ws, profileId },
    });
    expect(state?.accessTokenSealed).toBeNull();
    expect(
      (await complete(owner, { state: changed.state, code: changed.code })).body.code,
    ).toBe('OAUTH_STATE_INVALID');
  });

  it('refuses a sign-in finished after the person lost access', async () => {
    const started = await signIn(editor);
    await prisma.workspaceMember.deleteMany({
      where: { workspaceId: ws, userId: editor.user.id },
    });
    const res = await complete(editor, { state: started.state, code: started.code });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('OAUTH_STATE_INVALID');
  });

  it('keeps a working connection when a re-authorisation is cancelled; errors otherwise', async () => {
    // Connect again (the scope change above disconnected it), via the store.
    const tokens = fake.mint();
    const { OAuthTokenService } =
      await import('../../src/upstream-auth/oauth/oauth-token.service');
    const service = app.get(OAuthTokenService);
    await prisma.upstreamOAuthState.updateMany({
      where: { workspaceId: ws, profileId },
      data: service.tokenData(
        profileId,
        {
          accessToken: tokens.access,
          refreshToken: tokens.refresh,
          tokenType: 'Bearer',
          expiresIn: 3600,
          scope: 'read',
        },
        null,
      ),
    });
    const cancelled = await signIn();
    const kept = await complete(owner, {
      state: cancelled.state,
      error: 'access_denied',
    }).expect(200);
    expect(kept.body).toMatchObject({ status: 'CONNECTED', error: 'access_denied' });
    expect((await statusOf()).status).toBe('CONNECTED');

    await owner
      .post(`/projects/${slug}/auth-profiles/${profileId}/oauth/disconnect`)
      .expect(200);
    const denied = await signIn();
    const res = await complete(owner, {
      state: denied.state,
      error: 'access_denied',
      errorDescription: 'The user said no',
    }).expect(200);
    expect(res.body).toMatchObject({
      status: 'ERROR',
      error: 'access_denied: The user said no',
    });
    expect(await statusOf()).toMatchObject({
      status: 'ERROR',
      lastError: 'access_denied: The user said no',
    });
    const failed = await prisma.auditEvent.findFirst({
      where: {
        workspaceId: ws,
        action: 'credential.oauth_refresh_failed',
        targetId: profileId,
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(failed?.metadata).toMatchObject({
      phase: 'authorize',
      error: 'access_denied',
    });
  });

  it('applies the workspace MFA rule when finishing', async () => {
    const strong = await clientFor(app, owner.user, ws, { aal: 'aal2' });
    await prisma.workspace.update({
      where: { id: ws },
      data: { settings: { requireMfa: true } },
    });
    try {
      const started = await signIn(strong);
      const res = await complete(owner, { state: started.state, code: started.code });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('MFA_REQUIRED');
    } finally {
      await prisma.workspace.update({
        where: { id: ws },
        data: { settings: { requireMfa: false } },
      });
    }
  });

  it('never returns tokens or the verifier in profile views', async () => {
    const body = JSON.stringify(await profiles());
    for (const value of fake.issued) expect(body).not.toContain(value);
    expect(body).not.toMatch(/Sealed|verifier/i);
  });
});
