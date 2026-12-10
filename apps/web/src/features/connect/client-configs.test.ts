import { describe, expect, it } from 'vitest';
import { clientConfigs, KEY_PLACEHOLDER, shellQuote } from './client-configs';

const URL = 'https://api.example.com/mcp/pets';
const KEY = 'sa_live_abc123_secretpart';

const byId = (apiKey: string | null) =>
  Object.fromEntries(
    clientConfigs({ name: 'pets', url: URL, apiKey }).map((c) => [c.id, c.text]),
  );

describe('clientConfigs', () => {
  it('uses the placeholder when there is no key', () => {
    const configs = byId(null);
    for (const [id, text] of Object.entries(configs)) {
      if (id === 'vscode') continue;
      expect(text).toContain(KEY_PLACEHOLDER);
    }
  });

  it('renders each client with a real key', () => {
    const configs = byId(KEY);
    expect(configs['claude-code']).toMatchInlineSnapshot(
      `"claude mcp add --transport http pets https://api.example.com/mcp/pets --header 'Authorization: Bearer sa_live_abc123_secretpart'"`,
    );
    expect(configs['claude-desktop']).toMatchInlineSnapshot(`
      "{
        "mcpServers": {
          "pets": {
            "command": "npx",
            "args": [
              "-y",
              "mcp-remote@0.16.7",
              "https://api.example.com/mcp/pets",
              "--header",
              "Authorization:\${AUTH_HEADER}"
            ],
            "env": {
              "AUTH_HEADER": "Bearer sa_live_abc123_secretpart"
            }
          }
        }
      }"
    `);
    expect(configs.cursor).toMatchInlineSnapshot(`
      "{
        "mcpServers": {
          "pets": {
            "url": "https://api.example.com/mcp/pets",
            "headers": {
              "Authorization": "Bearer sa_live_abc123_secretpart"
            }
          }
        }
      }"
    `);
    expect(configs.curl).toMatchInlineSnapshot(`
      "curl -sS -X POST https://api.example.com/mcp/pets \\
        -H 'Authorization: Bearer sa_live_abc123_secretpart' \\
        -H 'Content-Type: application/json' \\
        -H 'Accept: application/json, text/event-stream' \\
        -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'"
    `);
  });

  it('never writes the key into the VS Code file', () => {
    const text = byId(KEY).vscode!;
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toMatchObject({
      inputs: [{ type: 'promptString', id: 'specagentify-pets-key', password: true }],
      servers: {
        pets: {
          type: 'http',
          url: URL,
          headers: { Authorization: 'Bearer ${input:specagentify-pets-key}' },
        },
      },
    });
  });

  it('emits valid JSON for every JSON client', () => {
    for (const config of clientConfigs({ name: 'pets', url: URL, apiKey: null })) {
      if (config.language === 'json')
        expect(() => JSON.parse(config.text)).not.toThrow();
    }
  });
});

describe('shellQuote', () => {
  it('leaves safe words alone and quotes the rest', () => {
    expect(shellQuote('https://a.example/mcp/x')).toBe('https://a.example/mcp/x');
    expect(shellQuote('a b')).toBe(`'a b'`);
    expect(shellQuote(`it's`)).toBe(`'it'\\''s'`);
  });
});
