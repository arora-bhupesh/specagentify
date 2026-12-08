import { OutboundRequestError } from '../common/net/outbound-error';
import type { PrismaService } from '../prisma/prisma.service';
import {
  allowedHostPatterns,
  matchesHostPattern,
  ProjectEgressPolicy,
} from './project-egress.policy';

describe('matchesHostPattern', () => {
  it.each([
    ['api.example.com', 'api.example.com', true],
    ['API.Example.com.', 'api.example.com', true],
    ['evil-api.example.com', 'api.example.com', false],
    ['api.example.com.evil.com', 'api.example.com', false],
    ['a.example.com', '*.example.com', true],
    ['a.b.example.com', '*.example.com', true],
    ['example.com', '*.example.com', false],
    ['notexample.com', '*.example.com', false],
    ['[::1]', '::1', true],
  ])('%s vs %s → %s', (host, pattern, expected) => {
    expect(matchesHostPattern(host, pattern)).toBe(expected);
  });
});

describe('allowedHostPatterns', () => {
  it('collects base URL hosts and extras, deduplicated', () => {
    expect(
      allowedHostPatterns([
        {
          baseUrl: 'https://api.example.com:8443/v1',
          extraAllowedHosts: ['*.cdn.com'],
        },
        { baseUrl: 'https://API.example.com', extraAllowedHosts: [] },
        { baseUrl: 'not a url', extraAllowedHosts: [] },
      ]),
    ).toEqual(['api.example.com', '*.cdn.com']);
  });
});

describe('ProjectEgressPolicy', () => {
  const WS = '11111111-1111-4111-8111-111111111111';
  const PROJECT = '22222222-2222-4222-8222-222222222222';

  function setup(rows: Array<{ baseUrl: string; extraAllowedHosts: string[] }>) {
    const findMany = jest.fn().mockResolvedValue(rows);
    const prisma = { projectEnvironment: { findMany } } as unknown as PrismaService;
    return { policy: new ProjectEgressPolicy(prisma), findMany };
  }

  const purpose = 'tool.call';

  it('applies no extra rule without a project', async () => {
    const { policy, findMany } = setup([]);
    await expect(
      policy.assertAllowed(new URL('https://anything.com'), { purpose: 'spec.fetch' }),
    ).resolves.toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('fails closed when the workspace is missing', async () => {
    const { policy } = setup([]);
    await expect(
      policy.assertAllowed(new URL('https://api.example.com'), {
        purpose,
        projectId: PROJECT,
      }),
    ).rejects.toBeInstanceOf(OutboundRequestError);
  });

  it('allows environment hosts and denies everything else', async () => {
    const { policy, findMany } = setup([
      { baseUrl: 'https://api.example.com', extraAllowedHosts: ['*.cdn.example.com'] },
    ]);
    const context = { purpose, workspaceId: WS, projectId: PROJECT };
    await expect(
      policy.assertAllowed(new URL('https://api.example.com/x'), context),
    ).resolves.toBeUndefined();
    await expect(
      policy.assertAllowed(new URL('https://img.cdn.example.com/a.png'), context),
    ).resolves.toBeUndefined();
    await expect(
      policy.assertAllowed(new URL('https://attacker.com'), context),
    ).rejects.toMatchObject({ reason: 'EGRESS_DENIED', host: 'attacker.com' });
    // Cached: one query for three checks, scoped to the tenant.
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      workspaceId: WS,
      projectId: PROJECT,
    });
  });

  it('denies everything for a project without environments', async () => {
    const { policy } = setup([]);
    await expect(
      policy.assertAllowed(new URL('https://api.example.com'), {
        purpose,
        workspaceId: WS,
        projectId: PROJECT,
      }),
    ).rejects.toMatchObject({ reason: 'EGRESS_DENIED' });
  });

  it('reloads after invalidate()', async () => {
    const { policy, findMany } = setup([
      { baseUrl: 'https://api.example.com', extraAllowedHosts: [] },
    ]);
    const context = { purpose, workspaceId: WS, projectId: PROJECT };
    await policy.assertAllowed(new URL('https://api.example.com'), context);
    findMany.mockResolvedValueOnce([]);
    policy.invalidate(PROJECT);
    await expect(
      policy.assertAllowed(new URL('https://api.example.com'), context),
    ).rejects.toMatchObject({ reason: 'EGRESS_DENIED' });
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
