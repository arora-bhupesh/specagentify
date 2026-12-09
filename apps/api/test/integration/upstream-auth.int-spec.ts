import type { NestExpressApplication } from '@nestjs/platform-express';
import { authProfileSchema } from '@specagentify/shared';
import { randomBytes } from 'node:crypto';
import type { Response } from 'supertest';
import { StaticKeyProvider } from '../../src/common/crypto/key-provider';
import { SecretBoxService } from '../../src/common/crypto/secret-box.service';
import { SecretRotationService } from '../../src/jobs/secret-rotation.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  AuthResolver,
  profileAad,
} from '../../src/upstream-auth/auth-resolver.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

/** Distinctive secrets: no response may ever contain one. */
const SECRETS = {
  bearer: 'bearer-secret-AAAAAAAAAAAA',
  header: 'header-secret-BBBBBBBBBBBB',
  query: 'query-secret-CCCCCCCCCCCC',
  basic: 'basic-secret-DDDDDDDDDDDD',
  replaced: 'replaced-secret-EEEEEEEEEE',
};

describe('Upstream auth profiles', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let editor: TestClient;
  let viewer: TestClient;
  let ws: string;
  let projectId: string;
  let toolId: string;
  let environmentId: string;
  const slug = 'creds';
  const responses: Response[] = [];

  const call = async (req: Promise<Response>): Promise<Response> => {
    const res = await req;
    responses.push(res);
    return res;
  };
  const create = (body: object) =>
    call(owner.post(`/projects/${slug}/auth-profiles`).send(body));
  const patch = (id: string, body: object) =>
    call(owner.patch(`/projects/${slug}/auth-profiles/${id}`).send(body));
  const sealedOf = async (id: string) =>
    (
      await prisma.upstreamAuthProfile.findFirstOrThrow({
        where: { id, workspaceId: ws },
      })
    ).secretSealed;

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('creds-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    for (const [label, role] of [
      ['creds-editor', 'EDITOR'],
      ['creds-viewer', 'VIEWER'],
    ] as const) {
      const user = newUser(label);
      const client = await clientFor(app, user, ws);
      await client.signIn();
      await prisma.workspaceMember.create({
        data: { workspaceId: ws, userId: user.id, role },
      });
      if (role === 'EDITOR') editor = client;
      else viewer = client;
    }
    const project = await owner
      .post('/projects')
      .send({
        name: 'Creds',
        slug,
        environment: { name: 'prod', baseUrl: 'https://api.example.com' },
      })
      .expect(201);
    projectId = project.body.id;
    environmentId = project.body.environments[0].id;
    const tool = await owner
      .post(`/projects/${slug}/tools/manual`)
      .send({ method: 'GET', path: '/items', summary: 'List items' })
      .expect(201);
    toolId = tool.body.id;
  });

  afterAll(async () => {
    // Contract: no response body of any call made here contains a secret.
    const bodies = responses.map((r) => JSON.stringify(r.body)).join('\n');
    for (const secret of Object.values(SECRETS)) expect(bodies).not.toContain(secret);
    await app.close();
  });

  let bearerId: string;

  it('creates every type, sealed, returning only a hint', async () => {
    const bearer = await create({
      name: 'Project token',
      type: 'BEARER',
      config: {},
      secret: SECRETS.bearer,
    });
    expect(bearer.status).toBe(201);
    expect(authProfileSchema.parse(bearer.body)).toMatchObject({
      type: 'BEARER',
      hasSecret: true,
      secretHint: '••••AAAA',
      config: { prefix: 'Bearer' },
      toolId: null,
    });
    bearerId = bearer.body.id;
    const sealed = (await sealedOf(bearerId))!;
    expect(sealed).not.toContain(SECRETS.bearer);
    expect(app.get(SecretBoxService).open(sealed, profileAad(bearerId))).toBe(
      SECRETS.bearer,
    );

    await create({
      name: 'Tool header',
      type: 'HEADER',
      config: { headerName: 'X-Api-Token' },
      secret: SECRETS.header,
      toolId,
    }).then((r) => expect(r.status).toBe(201));
    await create({
      name: 'Prod query key',
      type: 'API_KEY',
      config: { in: 'query', name: 'api_key' },
      secret: SECRETS.query,
      environmentId,
    }).then((r) => expect(r.status).toBe(201));
    await create({
      name: 'Basic login',
      type: 'BASIC',
      config: { username: 'svc' },
      secret: SECRETS.basic,
      isActive: false,
    }).then((r) => expect(r.status).toBe(201));
  });

  it('keeps the secret when it is not sent, and toggling active never touches it (W3)', async () => {
    const before = await sealedOf(bearerId);
    const renamed = await patch(bearerId, { version: 1, name: 'Main token' });
    expect(renamed.body).toMatchObject({ name: 'Main token', hasSecret: true });
    const off = await patch(bearerId, { version: 2, isActive: false });
    expect(off.body.isActive).toBe(false);
    const on = await patch(bearerId, { version: 3, isActive: true });
    expect(on.status).toBe(200);
    expect(await sealedOf(bearerId)).toBe(before);
    expect(
      await prisma.auditEvent.count({
        where: { targetId: bearerId, action: 'credential.deactivated' },
      }),
    ).toBe(1);
  });

  it('replaces or explicitly clears the secret', async () => {
    const replaced = await patch(bearerId, { version: 4, secret: SECRETS.replaced });
    expect(replaced.body.secretHint).toBe('••••EEEE');
    const cleared = await patch(bearerId, { version: 5, secret: null });
    expect(cleared.body).toMatchObject({ hasSecret: false, secretHint: null });
    expect(await sealedOf(bearerId)).toBeNull();
    await patch(bearerId, { version: 6, secret: SECRETS.bearer });
  });

  it('allows one active credential per scope', async () => {
    const second = await create({
      name: 'Second token',
      type: 'BEARER',
      config: {},
      secret: SECRETS.bearer,
    });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('CREDENTIAL_SCOPE_TAKEN');
    const inactive = await create({
      name: 'Spare token',
      type: 'BEARER',
      config: {},
      secret: SECRETS.bearer,
      isActive: false,
    });
    expect(inactive.status).toBe(201);
    const stale = await patch(bearerId, { version: 1, name: 'x' });
    expect(stale.status).toBe(409);
    expect(stale.body.details.current).toMatchObject({ id: bearerId, hasSecret: true });
  });

  it('rejects tools and environments from another project', async () => {
    await owner
      .post('/projects')
      .send({
        name: 'Other',
        slug: 'other-creds',
        environment: { name: 'x', baseUrl: 'https://x.example.com' },
      })
      .expect(201);
    const otherTool = await owner
      .post('/projects/other-creds/tools/manual')
      .send({ method: 'GET', path: '/x', summary: 'X' })
      .expect(201);
    const res = await create({
      name: 'Wrong tool',
      type: 'BEARER',
      config: {},
      secret: SECRETS.bearer,
      toolId: otherTool.body.id,
    });
    expect(res.status).toBe(404);
    const bad = await create({
      name: 'Bad header',
      type: 'HEADER',
      config: { headerName: 'Host' },
      secret: SECRETS.header,
    });
    expect(bad.status).toBe(400);
  });

  it('resolves the most specific credential and fails closed', async () => {
    const resolver = app.get(AuthResolver);
    const forTool = await resolver.resolve({
      workspaceId: ws,
      projectId,
      toolId,
      environmentId,
    });
    expect(forTool).toMatchObject({
      profile: { name: 'Tool header', scope: 'tool' },
      headers: { 'x-api-token': SECRETS.header },
    });
    const otherTool = await resolver.resolve({
      workspaceId: ws,
      projectId,
      toolId: null,
      environmentId,
    });
    expect(otherTool).toMatchObject({
      profile: { scope: 'project+environment' },
      query: { api_key: SECRETS.query },
    });
    const anyEnv = await resolver.resolve({
      workspaceId: ws,
      projectId,
      toolId: null,
      environmentId: null,
    });
    expect(anyEnv?.headers.authorization).toBe(`Bearer ${SECRETS.bearer}`);

    // The tool's own credential can't be opened: never fall back to the project one.
    const toolProfile = await prisma.upstreamAuthProfile.findFirstOrThrow({
      where: { workspaceId: ws, name: 'Tool header' },
    });
    await prisma.upstreamAuthProfile.updateMany({
      where: { id: toolProfile.id, workspaceId: ws },
      data: { secretSealed: 'v1.gone.AAAA.AAAA.AAAA' },
    });
    await expect(
      resolver.resolve({ workspaceId: ws, projectId, toolId, environmentId }),
    ).rejects.toMatchObject({
      code: 'CREDENTIAL_UNAVAILABLE',
    });
    await prisma.upstreamAuthProfile.deleteMany({
      where: { id: toolProfile.id, workspaceId: ws },
    });
  });

  it('shows which credential a tool uses, without the secret', async () => {
    const detail = await call(owner.get(`/projects/${slug}/tools/${toolId}`));
    expect(detail.body.credential).toMatchObject({
      name: 'Prod query key',
      scope: 'project+environment',
    });
  });

  it('re-seals under a new active key without touching updatedAt', async () => {
    const before = await prisma.upstreamAuthProfile.findFirstOrThrow({
      where: { id: bearerId, workspaceId: ws },
    });
    const keys = {
      ...JSON.parse(process.env.SECRETS_ENCRYPTION_KEYS!),
      k2: randomBytes(32).toString('base64'),
    };
    const newBox = new SecretBoxService(new StaticKeyProvider(keys, 'k2'));
    const result = await new SecretRotationService(prisma, newBox).rotate();
    expect(result.resealed).toBeGreaterThanOrEqual(3);
    const after = await prisma.upstreamAuthProfile.findFirstOrThrow({
      where: { id: bearerId, workspaceId: ws },
    });
    expect(after.secretSealed!.split('.')[1]).toBe('k2');
    expect(newBox.open(after.secretSealed!, profileAad(bearerId))).toBe(SECRETS.bearer);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.version).toBe(before.version);
  });

  it('lets viewers read but only owners and admins write', async () => {
    const list = await call(viewer.get(`/projects/${slug}/auth-profiles`));
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(4);
    const denied = await call(
      editor
        .post(`/projects/${slug}/auth-profiles`)
        .send({ name: 'E', type: 'BEARER', config: {}, secret: SECRETS.bearer }),
    );
    expect(denied.status).toBe(403);
    await call(editor.delete(`/projects/${slug}/auth-profiles/${bearerId}`)).then((r) =>
      expect(r.status).toBe(403),
    );
    const removed = await call(
      owner.delete(`/projects/${slug}/auth-profiles/${bearerId}`),
    );
    expect(removed.status).toBe(204);
  });
});
