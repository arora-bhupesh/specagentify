import type { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env';
import type { JobContext } from '../jobs/job-handler.decorator';
import type { JobTx, OutboxService } from '../jobs/outbox.service';
import type { EmailMessage, EmailSender } from '../members/email-sender';
import type { PrismaService } from '../prisma/prisma.service';
import { quoted } from '../common/text/quoted';
import { isErrorSpike } from './error-spike';
import { NotificationEmailHandler } from './notification-email.handler';
import {
  expiryThreshold,
  hourBucket,
  type NotificationEvent,
  renderNotification,
} from './notification-templates';
import { NotificationsService } from './notifications.service';

const WS = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-15T10:20:00.000Z');
const OWNER = '00000000-0000-4000-8000-000000000001';
const ADMIN = '00000000-0000-4000-8000-000000000002';
const EDITOR = '00000000-0000-4000-8000-000000000003';
const VIEWER = '00000000-0000-4000-8000-000000000004';

const oauthEvent: NotificationEvent = {
  type: 'oauth.connection_error',
  workspaceId: WS,
  profileId: '22222222-2222-4222-8222-222222222222',
  profileName: 'Salesforce',
  projectSlug: 'crm',
};

describe('quoted', () => {
  it('strips control characters and caps by code point', () => {
    expect(quoted('a\nb\u0007c')).toBe('“a b c”');
    expect(quoted('😀'.repeat(100), 5)).toBe('“😀😀😀😀…”');
  });
});

describe('notification templates', () => {
  it('builds OAuth alerts from names and slugs, bucketed by UTC hour', () => {
    const n = renderNotification(oauthEvent, NOW);
    expect(n.title).toBe('OAuth connection “Salesforce” broke');
    expect(n.link).toBe('/projects/crm/credentials');
    expect(n.dedupeKey).toBe(
      `oauth.connection_error:${oauthEvent.profileId}:2026-12-15T10`,
    );
    expect(hourBucket(new Date('2026-12-15T10:59:59Z'))).toBe('2026-12-15T10');
  });

  it('masks a name that looks like a credential', () => {
    const n = renderNotification(
      { ...oauthEvent, profileName: 'Bearer abc.def.ghi sa_live_abcdef123' },
      NOW,
    );
    expect(`${n.title} ${n.body}`).not.toMatch(/abc\.def|sa_live_abc/);
  });

  it('warns about keys at 7 days and again inside the last day, keyed by expiry', () => {
    const base = {
      type: 'apikey.expiring' as const,
      workspaceId: WS,
      keyId: '33333333-3333-4333-8333-333333333333',
      keyName: 'CI bot',
      createdById: OWNER,
    };
    const week = renderNotification(
      { ...base, expiresAt: new Date('2026-12-20T00:00:00Z') },
      NOW,
    );
    expect(week.title).toBe('API key “CI bot” expires in 5 days');
    expect(week.dedupeKey).toMatch(/:7d$/);
    const day = renderNotification(
      { ...base, expiresAt: new Date('2026-12-16T00:00:00Z') },
      NOW,
    );
    expect(day.title).toBe('API key “CI bot” expires within a day');
    expect(day.dedupeKey).toMatch(/:1d$/);
    expect(day.dedupeKey).not.toBe(week.dedupeKey);
    expect(expiryThreshold(new Date(NOW.getTime() + 86_400_000), NOW)).toBe('1d');
    expect(expiryThreshold(new Date(NOW.getTime() + 86_400_001), NOW)).toBe('7d');
  });

  it('reports a spike with counts only', () => {
    const n = renderNotification(
      {
        type: 'activity.error_rate_spike',
        workspaceId: WS,
        projectId: '44444444-4444-4444-8444-444444444444',
        projectSlug: 'pets',
        projectName: 'Pets',
        calls: 40,
        errors: 12,
      },
      NOW,
    );
    expect(n.body).toContain('12 of 40 calls (30%)');
    expect(n.link).toBe('/projects/pets/activity');
  });
});

describe('isErrorSpike', () => {
  it('needs 20 calls and a quarter of them failing', () => {
    expect(isErrorSpike(19, 19)).toBe(false);
    expect(isErrorSpike(20, 5)).toBe(true);
    expect(isErrorSpike(20, 4)).toBe(false);
    expect(isErrorSpike(100, 25)).toBe(true);
  });
});

function emitter(options: {
  members: Array<{ userId: string; role: string }>;
  workspaceDeleted?: boolean;
  preferences?: Array<{ userId: string; email: boolean }>;
  provider?: 'console' | 'none';
}) {
  const createManyAndReturn = jest.fn(
    async ({ data }: { data: Array<{ userId: string }> }) =>
      data.map((row, index) => ({ id: `id-${index}`, userId: row.userId })),
  );
  const tx = {
    workspace: {
      findFirst: jest.fn(async () => (options.workspaceDeleted ? null : { id: WS })),
    },
    workspaceMember: { findMany: jest.fn(async () => options.members) },
    notification: { createManyAndReturn },
    notificationPreference: {
      findMany: jest.fn(async () => options.preferences ?? []),
    },
  } as unknown as JobTx;
  const enqueue = jest.fn(async () => ({}));
  const outbox = { enqueue } as unknown as OutboxService;
  const config = {
    get: (key: string) =>
      key === 'EMAIL_PROVIDER' ? (options.provider ?? 'console') : undefined,
  } as unknown as ConfigService<AppEnv, true>;
  return {
    service: new NotificationsService(outbox, config),
    tx,
    createManyAndReturn,
    enqueue,
  };
}

const team = [
  { userId: OWNER, role: 'OWNER' },
  { userId: ADMIN, role: 'ADMIN' },
  { userId: EDITOR, role: 'EDITOR' },
  { userId: VIEWER, role: 'VIEWER' },
];

describe('NotificationsService.emit', () => {
  it('tells only people who may fix it, and emails those who want it', async () => {
    const { service, tx, createManyAndReturn, enqueue } = emitter({
      members: team,
      preferences: [{ userId: ADMIN, email: false }],
    });
    await expect(service.emit(tx, oauthEvent, NOW)).resolves.toBe(2);
    const rows = createManyAndReturn.mock.calls[0]![0].data;
    expect(rows.map((r) => r.userId)).toEqual([OWNER, ADMIN]);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('does nothing (and never throws) when nobody may be told', async () => {
    const empty = emitter({ members: [{ userId: VIEWER, role: 'VIEWER' }] });
    await expect(empty.service.emit(empty.tx, oauthEvent, NOW)).resolves.toBe(0);
    expect(empty.createManyAndReturn).not.toHaveBeenCalled();
    const gone = emitter({ members: team, workspaceDeleted: true });
    await expect(gone.service.emit(gone.tx, oauthEvent, NOW)).resolves.toBe(0);
  });

  it('sends key alerts to the creator, or the admins when the creator lost access', async () => {
    const event = {
      type: 'apikey.expiring' as const,
      workspaceId: WS,
      keyId: '33333333-3333-4333-8333-333333333333',
      keyName: 'bot',
      createdById: EDITOR,
      expiresAt: new Date('2026-12-18T00:00:00Z'),
    };
    const own = emitter({ members: team });
    await own.service.emit(own.tx, event, NOW);
    expect(own.createManyAndReturn.mock.calls[0]![0].data.map((r) => r.userId)).toEqual(
      [EDITOR],
    );
    const fallback = emitter({ members: team.filter((m) => m.userId !== EDITOR) });
    await fallback.service.emit(fallback.tx, event, NOW);
    expect(
      fallback.createManyAndReturn.mock.calls[0]![0].data.map((r) => r.userId),
    ).toEqual([OWNER, ADMIN]);
  });

  it('queues no email when the server cannot send any', async () => {
    const { service, tx, enqueue } = emitter({ members: team, provider: 'none' });
    await service.emit(tx, oauthEvent, NOW);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('NotificationEmailHandler', () => {
  const notification = {
    id: '55555555-5555-4555-8555-555555555555',
    workspaceId: WS,
    userId: ADMIN,
    type: 'oauth.connection_error',
    title: 'OAuth connection “Salesforce” broke',
    body: 'Body',
    link: '/projects/crm/credentials',
    emailedAt: null as Date | null,
  };

  function handler(state: {
    role?: string | null;
    email?: boolean | null;
    emailedAt?: Date | null;
    workspaceDeleted?: boolean;
  }) {
    const sent: EmailMessage[] = [];
    const sender: EmailSender = {
      provider: 'console',
      send: async (message) => {
        sent.push(message);
      },
    };
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      notification: {
        findFirst: jest.fn(async () => ({
          ...notification,
          emailedAt: state.emailedAt ?? null,
        })),
        updateMany,
      },
      workspace: {
        findFirst: jest.fn(async () => (state.workspaceDeleted ? null : { id: WS })),
      },
      workspaceMember: {
        findUnique: jest.fn(async () =>
          state.role === null ? null : { role: state.role ?? 'ADMIN' },
        ),
      },
      notificationPreference: {
        findUnique: jest.fn(async () =>
          state.email === undefined || state.email === null
            ? null
            : { email: state.email },
        ),
      },
      user: { findUnique: jest.fn(async () => ({ email: 'admin@example.com' })) },
    } as unknown as PrismaService;
    const config = {
      get: (key: string) =>
        key === 'PUBLIC_WEB_URL' ? 'https://app.example.com' : undefined,
    } as unknown as ConfigService<AppEnv, true>;
    const ctx = {
      operation: { workspaceId: WS },
      input: { notificationId: notification.id },
    } as unknown as JobContext<{ notificationId: string }>;
    return {
      run: () => new NotificationEmailHandler(prisma, sender, config).run(ctx),
      sent,
      updateMany,
    };
  }

  it('sends once with a link that opens the right workspace', async () => {
    const h = handler({});
    await expect(h.run()).resolves.toEqual({ sent: true });
    expect(h.sent[0]!.to).toBe('admin@example.com');
    expect(h.sent[0]!.text).toContain(
      `https://app.example.com/projects/crm/credentials?workspace=${WS}`,
    );
    expect(h.sent[0]!.text).toContain('https://app.example.com/account/notifications');
    expect(h.updateMany).toHaveBeenCalled();
  });

  it.each([
    ['email turned off', { email: false }],
    ['demoted', { role: 'EDITOR' }],
    ['removed', { role: null }],
    ['already sent', { emailedAt: new Date() }],
    ['workspace deleted', { workspaceDeleted: true }],
  ])('sends nothing when %s', async (_label, state) => {
    const h = handler(state);
    await expect(h.run()).resolves.toEqual({ sent: false });
    expect(h.sent).toHaveLength(0);
  });
});
