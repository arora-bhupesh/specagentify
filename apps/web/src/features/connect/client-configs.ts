/** Shown in place of the key unless one was just created on this page. */
export const KEY_PLACEHOLDER = '<YOUR_API_KEY>';

/** Pinned: the Claude Desktop config runs it with `npx`. */
export const MCP_REMOTE_PACKAGE = 'mcp-remote@0.16.7';

/** MCP protocol revision the server speaks (S11). */
export const MCP_PROTOCOL_VERSION = '2025-11-25';

export type ClientConfigInput = {
  /** Server name in the client: the project slug. */
  name: string;
  /** Full MCP endpoint, e.g. `https://api.example.com/mcp/pets`. */
  url: string;
  /** The real key, or null for the placeholder. */
  apiKey: string | null;
};

export type ClientConfig = {
  id: 'claude-code' | 'claude-desktop' | 'cursor' | 'vscode' | 'curl';
  label: string;
  /** Where the text goes. */
  where: string;
  language: 'shell' | 'json';
  text: string;
};

/** POSIX single-quoted shell word. */
export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export function clientConfigs({
  name,
  url,
  apiKey,
}: ClientConfigInput): ClientConfig[] {
  const key = apiKey ?? KEY_PLACEHOLDER;
  const bearer = `Bearer ${key}`;
  const inputId = `specagentify-${name}-key`;
  const initialize = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'curl', version: '1.0' },
    },
  });
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      where:
        'Run in a terminal. With a real key in it, the command stays in your shell history.',
      language: 'shell',
      text: [
        'claude mcp add --transport http',
        shellQuote(name),
        shellQuote(url),
        '--header',
        shellQuote(`Authorization: ${bearer}`),
      ].join(' '),
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      where:
        'Add to claude_desktop_config.json (Settings → Developer → Edit config), then restart Claude. Needs Node.js.',
      language: 'json',
      text: json({
        mcpServers: {
          [name]: {
            command: 'npx',
            args: [
              '-y',
              MCP_REMOTE_PACKAGE,
              url,
              '--header',
              'Authorization:${AUTH_HEADER}',
            ],
            env: { AUTH_HEADER: bearer },
          },
        },
      }),
    },
    {
      id: 'cursor',
      label: 'Cursor',
      where:
        'Add to ~/.cursor/mcp.json (or .cursor/mcp.json in a project, but don’t commit a key).',
      language: 'json',
      text: json({
        mcpServers: { [name]: { url, headers: { Authorization: bearer } } },
      }),
    },
    {
      id: 'vscode',
      label: 'VS Code',
      where:
        'Add to .vscode/mcp.json. VS Code asks for the key when the server starts, so it never sits in the file.',
      language: 'json',
      text: json({
        inputs: [
          {
            type: 'promptString',
            id: inputId,
            description: `SpecAgentify API key for ${name}`,
            password: true,
          },
        ],
        servers: {
          [name]: {
            type: 'http',
            url,
            headers: { Authorization: `Bearer \${input:${inputId}}` },
          },
        },
      }),
    },
    {
      id: 'curl',
      label: 'curl',
      where: 'Checks the connection: a working setup answers with the server’s name.',
      language: 'shell',
      text: [
        `curl -sS -X POST ${shellQuote(url)}`,
        `  -H ${shellQuote(`Authorization: ${bearer}`)}`,
        `  -H 'Content-Type: application/json'`,
        `  -H 'Accept: application/json, text/event-stream'`,
        `  -d ${shellQuote(initialize)}`,
      ].join(' \\\n'),
    },
  ];
}
