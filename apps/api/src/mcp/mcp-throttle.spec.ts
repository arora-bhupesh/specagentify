import type { ExecutionContext } from '@nestjs/common';
import { generateKey } from '../api-keys/key-format';
import { isMcpRequest, mcpTracker } from './mcp-throttle';

const http = (path: string) =>
  ({
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => ({ path }) }),
  }) as unknown as ExecutionContext;

describe('MCP throttling', () => {
  it('recognises /mcp paths only', () => {
    expect(isMcpRequest(http('/mcp/pets'))).toBe(true);
    expect(isMcpRequest(http('/api/mcp/pets'))).toBe(false);
    expect(isMcpRequest(http('/mcpx'))).toBe(false);
  });

  it('tracks well-formed keys by a hash of the whole key, others by IP', () => {
    const { key } = generateKey('test');
    const tracker = mcpTracker({
      headers: { authorization: `Bearer ${key}` },
      ip: '1.2.3.4',
    });
    expect(tracker).toMatch(/^key:[A-Za-z0-9_-]{43}$/);
    expect(tracker).not.toContain(key.split('_')[2]);
    expect(
      mcpTracker({ headers: { authorization: 'Bearer nope' }, ip: '1.2.3.4' }),
    ).toBe('ip:1.2.3.4');
    expect(mcpTracker({ headers: {}, ip: '5.6.7.8' })).toBe('ip:5.6.7.8');
  });
});
