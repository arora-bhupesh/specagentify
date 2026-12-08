import { describe, expect, it } from 'vitest';
import { ApiClientError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';

const error = (code: string, message = 'Server message', hint?: string) =>
  new ApiClientError({ statusCode: 400, code, message, hint, requestId: 'req-1' });

describe('describeError', () => {
  it.each([
    ['UNAUTHENTICATED', 'sign-in'],
    ['FORBIDDEN', 'none'],
    ['NOT_FOUND', 'go-home'],
    ['VERSION_CONFLICT', 'reload'],
    ['RATE_LIMITED', 'retry'],
    ['INTERNAL_ERROR', 'retry'],
  ])('maps %s to the %s action', (code, action) => {
    expect(describeError(error(code)).action).toBe(action);
  });

  it('shows the server’s plain-language reason for 403s', () => {
    expect(
      describeError(error('FORBIDDEN', 'Only owners can change workspace settings.'))
        .description,
    ).toBe('Only owners can change workspace settings.');
  });

  it('falls back to message + hint for codes it doesn’t know yet', () => {
    expect(
      describeError(error('CODE_FROM_THE_FUTURE', 'New thing', 'Do this')),
    ).toMatchObject({
      title: 'New thing',
      description: 'Do this',
      requestId: 'req-1',
    });
  });

  it('treats non-API failures as connectivity problems', () => {
    expect(describeError(new TypeError('Failed to fetch'))).toMatchObject({
      action: 'retry',
    });
  });
});
