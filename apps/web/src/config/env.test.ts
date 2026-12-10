import { describe, expect, it } from 'vitest';
import { mcpUrl, parseWebEnv } from './env';

const base = { VITE_DISABLE_AUTH: 'true' };

describe('VITE_PUBLIC_API_URL', () => {
  it('strips a trailing slash and builds MCP URLs', () => {
    const env = parseWebEnv({
      ...base,
      VITE_PUBLIC_API_URL: 'https://api.example.com/',
    });
    expect(env.VITE_PUBLIC_API_URL).toBe('https://api.example.com');
    expect(mcpUrl('my project', null, env.VITE_PUBLIC_API_URL)).toBe(
      'https://api.example.com/mcp/my%20project',
    );
    expect(mcpUrl('shop', 'support bot', env.VITE_PUBLIC_API_URL)).toBe(
      'https://api.example.com/mcp/shop/support%20bot',
    );
  });

  it('treats blank or invalid values as not configured instead of crashing', () => {
    for (const value of [
      '',
      '  ',
      'ftp://api.example.com',
      'not a url',
      'https://a.example.com/?x=1',
    ]) {
      expect(
        parseWebEnv({ ...base, VITE_PUBLIC_API_URL: value }).VITE_PUBLIC_API_URL,
      ).toBeUndefined();
    }
    expect(mcpUrl('p', null, null)).toBeNull();
  });
});
