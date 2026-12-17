import { describe, expect, it } from 'vitest';
import {
  isAppPath,
  notificationTypeInfo,
  notificationTypes,
  updateNotificationPreferenceSchema,
} from '../index';

describe('notifications', () => {
  it('describes every type', () => {
    for (const type of notificationTypes) {
      expect(notificationTypeInfo[type].label.length).toBeGreaterThan(0);
    }
  });

  it('only follows app-relative links', () => {
    expect(isAppPath('/api-keys')).toBe(true);
    expect(isAppPath('/projects/pets/activity?x=1')).toBe(true);
    for (const bad of [
      '//evil.example',
      'https://evil.example',
      'javascript:alert(1)',
      '/\\evil.example',
      '',
      null,
    ]) {
      expect(isAppPath(bad)).toBe(false);
    }
  });

  it('accepts only the email switch', () => {
    expect(updateNotificationPreferenceSchema.parse({ email: false })).toEqual({
      email: false,
    });
    expect(() =>
      updateNotificationPreferenceSchema.parse({ email: true, inApp: false }),
    ).toThrow();
    expect(() => updateNotificationPreferenceSchema.parse({ email: 'yes' })).toThrow();
  });
});
