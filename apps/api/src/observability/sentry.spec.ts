import type { ErrorEvent } from '@sentry/node';
import { scrubEvent } from './sentry';

describe('scrubEvent', () => {
  it('removes cookies, bodies, query strings, credentials and user PII', () => {
    const event = scrubEvent({
      type: undefined,
      request: {
        url: 'https://api.example.com/api/x?token=SECRET',
        query_string: 'token=SECRET',
        cookies: { sid: 'abc' },
        data: { password: 'hunter2' },
        headers: {
          Authorization: 'Bearer x',
          'x-api-key': 'sa_live_x',
          accept: 'json',
        },
      },
      user: { id: 'u1', email: 'ada@example.com', ip_address: '1.2.3.4' },
    } as ErrorEvent);

    expect(event.request?.url).toBe('https://api.example.com/api/x');
    expect(event.request?.query_string).toBeUndefined();
    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.data).toBeUndefined();
    expect(event.request?.headers).toEqual({
      Authorization: '[redacted]',
      'x-api-key': '[redacted]',
      accept: 'json',
    });
    expect(event.user).toEqual({ id: 'u1' });
  });
});
