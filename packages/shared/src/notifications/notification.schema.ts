import { z } from 'zod';

/**
 * Alerts (S21). In-app is always on; email is a per-person choice per type.
 * Adding a type: add it here, then a template, a recipient permission and an
 * `emit` call in the source's transaction (see apps/api SETUP.md).
 */
export const notificationTypes = [
  'oauth.connection_error',
  'apikey.expiring',
  'activity.error_rate_spike',
  'enrichment.ready',
] as const;

export type NotificationType = (typeof notificationTypes)[number];

export const notificationTypeSchema = z.enum(notificationTypes);

export const notificationTypeInfo: Readonly<
  Record<
    NotificationType,
    { label: string; description: string; defaultEmail: boolean }
  >
> = {
  'oauth.connection_error': {
    label: 'An OAuth connection broke',
    description: 'An upstream sign-in stopped working; agent calls that need it fail.',
    defaultEmail: true,
  },
  'apikey.expiring': {
    label: 'An API key is about to expire',
    description: 'A week and a day before a key you own stops working.',
    defaultEmail: true,
  },
  'activity.error_rate_spike': {
    label: 'A project’s error rate spiked',
    description: 'At least a quarter of the last 15 minutes’ calls failed.',
    defaultEmail: false,
  },
  'enrichment.ready': {
    label: 'AI suggestions are ready',
    description: 'A run you started left suggestions to review.',
    defaultEmail: false,
  },
};

export const notificationSchema = z.object({
  id: z.uuid(),
  type: notificationTypeSchema,
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});

export type NotificationView = z.infer<typeof notificationSchema>;

export const unreadCountSchema = z.object({ count: z.number().int().min(0) });

export const notificationPreferenceSchema = z.object({
  type: notificationTypeSchema,
  label: z.string(),
  description: z.string(),
  email: z.boolean(),
});

export type NotificationPreferenceView = z.infer<typeof notificationPreferenceSchema>;

export const notificationPreferencesSchema = z.object({
  /** False when the server can't send email (EMAIL_PROVIDER=none). */
  emailAvailable: z.boolean(),
  items: z.array(notificationPreferenceSchema),
});

export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

export const updateNotificationPreferenceSchema = z
  .object({ email: z.boolean() })
  .strict();

export type UpdateNotificationPreference = z.infer<
  typeof updateNotificationPreferenceSchema
>;

/** The highest unread count the API reports; the UI shows "99+" above 99. */
export const UNREAD_COUNT_CAP = 100;

/**
 * A notification link the app may follow: an app-relative path, never a
 * protocol-relative or absolute URL.
 */
export function isAppPath(link: string | null | undefined): link is string {
  return (
    typeof link === 'string' &&
    link.startsWith('/') &&
    !link.startsWith('//') &&
    !link.includes('\\')
  );
}
