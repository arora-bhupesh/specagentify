import type { ConfigService } from '@nestjs/config';
import type { SecretBoxService } from '../common/crypto/secret-box.service';
import type { AppEnv } from '../config/env';
import type { JobContext } from '../jobs/job-handler.decorator';
import type { PrismaService } from '../prisma/prisma.service';
import type { EmailMessage, EmailSender } from './email-sender';
import { InviteEmailHandler } from './invite-email.handler';

const WS = '11111111-1111-4111-8111-111111111111';
const INVITE = '22222222-2222-4222-8222-222222222222';

function setup(invite: Record<string, unknown> | null) {
  const sent: EmailMessage[] = [];
  const sender: EmailSender = {
    provider: 'resend',
    send: async (message) => {
      sent.push(message);
    },
  };
  const updateMany = jest.fn(async () => ({ count: 1 }));
  const prisma = {
    workspaceInvite: { findFirst: jest.fn(async () => invite), updateMany },
    user: {
      findUnique: jest.fn(async () => ({
        email: 'boss@acme.com',
        displayName: 'Boss\nInjected',
      })),
    },
  } as unknown as PrismaService;
  const box = { open: jest.fn(() => 'the-token') } as unknown as SecretBoxService;
  const config = {
    get: (key: string) =>
      key === 'PUBLIC_WEB_URL' ? 'https://app.example.com' : undefined,
  } as unknown as ConfigService<AppEnv, true>;
  const handler = new InviteEmailHandler(prisma, box, sender, config);
  const ctx = {
    operation: { workspaceId: WS },
    input: { inviteId: INVITE },
  } as unknown as JobContext<{ inviteId: string }>;
  return { handler, ctx, sent, updateMany };
}

const pending = {
  id: INVITE,
  workspaceId: WS,
  email: 'jane@example.com',
  role: 'EDITOR',
  tokenSealed: 'sealed',
  invitedById: '33333333-3333-4333-8333-333333333333',
  acceptedAt: null,
  revokedAt: null,
  expiresAt: new Date(Date.now() + 86_400_000),
  workspace: { name: 'Acme', deletedAt: null },
};

describe('InviteEmailHandler', () => {
  it('sends the link once, then clears the sealed token', async () => {
    const { handler, ctx, sent, updateMany } = setup(pending);
    await expect(handler.run(ctx)).resolves.toEqual({ sent: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('jane@example.com');
    expect(sent[0]!.text).toContain('https://app.example.com/invite#token=the-token');
    expect(sent[0]!.text).toContain('“Boss Injected”');
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: INVITE, workspaceId: WS },
      data: { tokenSealed: null },
    });
  });

  it.each([
    ['revoked', { revokedAt: new Date() }],
    ['accepted', { acceptedAt: new Date() }],
    ['already sent', { tokenSealed: null }],
    ['in a deleted workspace', { workspace: { name: 'Acme', deletedAt: new Date() } }],
  ])('sends nothing when the invite is %s', async (_label, change) => {
    const { handler, ctx, sent } = setup({ ...pending, ...change });
    await expect(handler.run(ctx)).resolves.toEqual({ sent: false });
    expect(sent).toHaveLength(0);
  });
});
