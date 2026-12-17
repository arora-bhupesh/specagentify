import {
  type NotificationType,
  notificationTypeInfo,
  type Permission,
} from '@specagentify/shared';
import { redactSensitive } from '../common/redaction';
import { quoted } from '../common/text/quoted';

/**
 * What a source tells the notifier: ids, slugs, names and counts only. Never
 * pass upstream error text, request or response data, or anything secret.
 */
export type NotificationEvent =
  | {
      type: 'oauth.connection_error';
      workspaceId: string;
      profileId: string;
      profileName: string;
      projectSlug: string;
    }
  | {
      type: 'apikey.expiring';
      workspaceId: string;
      keyId: string;
      keyName: string;
      createdById: string;
      expiresAt: Date;
    }
  | {
      type: 'activity.error_rate_spike';
      workspaceId: string;
      projectId: string;
      projectSlug: string;
      projectName: string;
      calls: number;
      errors: number;
    }
  | {
      type: 'enrichment.ready';
      workspaceId: string;
      projectId: string;
      projectSlug: string;
      projectName: string;
      startedById: string;
      suggestions: number;
    };

export type RenderedNotification = {
  targetType: string;
  targetId: string;
  title: string;
  body: string;
  link: string;
  dedupeKey: string;
};

/**
 * Who may receive a type, checked when emitting and again right before an
 * email goes out (a demoted member stops getting them). `apikey.expiring`
 * goes to the key's creator first; see `NotificationsService.recipients`.
 */
export const recipientPermission: Readonly<Record<NotificationType, Permission>> = {
  'oauth.connection_error': 'credentials:write',
  'apikey.expiring': 'apikeys:manage:own',
  'activity.error_rate_spike': 'tools:write',
  'enrichment.ready': 'tools:write',
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** `2026-12-15T14`: the same alert lands at most once per target per UTC hour. */
export function hourBucket(now: Date): string {
  return now.toISOString().slice(0, 13);
}

/** `1d` inside the last day, otherwise `7d`. */
export function expiryThreshold(expiresAt: Date, now: Date): '1d' | '7d' {
  return expiresAt.getTime() - now.getTime() <= DAY_MS ? '1d' : '7d';
}

function segment(value: string): string {
  return encodeURIComponent(value);
}

/** Masks anything that looks like a credential, should a name contain one. */
function safe(text: string): string {
  return redactSensitive(text) as string;
}

export function renderNotification(
  event: NotificationEvent,
  now: Date,
): RenderedNotification {
  const rendered = render(event, now);
  return {
    ...rendered,
    title: safe(rendered.title).slice(0, 200),
    body: safe(rendered.body).slice(0, 1000),
  };
}

function render(event: NotificationEvent, now: Date): RenderedNotification {
  switch (event.type) {
    case 'oauth.connection_error': {
      const name = quoted(event.profileName);
      return {
        targetType: 'upstream_auth_profile',
        targetId: event.profileId,
        title: `OAuth connection ${name} broke`,
        body: `The upstream sign-in for ${name} in project ${event.projectSlug} stopped working, so agent calls that need it fail. Reconnect it on the project’s Credentials tab.`,
        link: `/projects/${segment(event.projectSlug)}/credentials`,
        dedupeKey: `${event.type}:${event.profileId}:${hourBucket(now)}`,
      };
    }
    case 'apikey.expiring': {
      const name = quoted(event.keyName);
      const threshold = expiryThreshold(event.expiresAt, now);
      const days = Math.max(
        1,
        Math.ceil((event.expiresAt.getTime() - now.getTime()) / DAY_MS),
      );
      return {
        targetType: 'api_key',
        targetId: event.keyId,
        title:
          threshold === '1d'
            ? `API key ${name} expires within a day`
            : `API key ${name} expires in ${days} days`,
        body: `${name} stops working on ${event.expiresAt.toUTCString()}. Rotate it, or change its expiry, before agents using it fail.`,
        link: '/api-keys',
        dedupeKey: `${event.type}:${event.keyId}:${event.expiresAt.getTime()}:${threshold}`,
      };
    }
    case 'activity.error_rate_spike': {
      const name = quoted(event.projectName);
      const percent = Math.round((event.errors / event.calls) * 100);
      return {
        targetType: 'project',
        targetId: event.projectId,
        title: `Error rate spiked in ${name}`,
        body: `${event.errors} of ${event.calls} calls (${percent}%) failed in the last 15 minutes. Check the project’s activity for the failing tools.`,
        link: `/projects/${segment(event.projectSlug)}/activity`,
        dedupeKey: `${event.type}:${event.projectId}:${hourBucket(now)}`,
      };
    }
    case 'enrichment.ready': {
      const name = quoted(event.projectName);
      const one = event.suggestions === 1;
      return {
        targetType: 'project',
        targetId: event.projectId,
        title: `AI suggestions are ready for ${name}`,
        body: `${event.suggestions} suggestion${one ? ' is' : 's are'} waiting for your review. Nothing changes for agents until you accept ${one ? 'it' : 'them'}.`,
        link: `/projects/${segment(event.projectSlug)}/suggestions`,
        dedupeKey: `${event.type}:${event.projectId}:${hourBucket(now)}`,
      };
    }
  }
}

export function emailWanted(
  type: NotificationType,
  preference: { email: boolean } | null | undefined,
): boolean {
  return preference?.email ?? notificationTypeInfo[type].defaultEmail;
}
