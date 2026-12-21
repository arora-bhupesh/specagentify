#!/usr/bin/env node
// Seeds the MCP load test through the API's own endpoints. The API must run
// with DISABLE_AUTH=true (local only: refused when NODE_ENV=production) and
// OUTBOUND_ALLOW_PRIVATE=true (the stub upstream is on 127.0.0.1).
//
// Creates a project whose environment points at the stub upstream, one
// read-only manual tool (GET /books/{bookId}) and N API keys, then prints
// { slug, tool, keys } as JSON for load.mjs.
//
//   node infra/loadtest/seed.mjs --api http://127.0.0.1:3100 \
//     --upstream http://127.0.0.1:4100 --keys 20 --max-concurrent 100 \
//     > /tmp/loadtest-seed.json
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    api: { type: 'string', default: 'http://127.0.0.1:3100' },
    upstream: { type: 'string', default: 'http://127.0.0.1:4100' },
    keys: { type: 'string', default: '1' },
    // Project setting `maxConcurrentCalls` (1–100, default 10): concurrent
    // upstream calls per project, per API instance.
    'max-concurrent': { type: 'string' },
  },
});
const api = values.api.replace(/\/+$/, '');
let workspaceId;

async function call(method, path, body) {
  const response = await fetch(`${api}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} → ${response.status}: ${text.slice(0, 500)}`);
  }
  return text ? JSON.parse(text) : undefined;
}

const session = await call('GET', '/auth/me');
workspaceId = session.defaultWorkspaceId;

const suffix = randomBytes(3).toString('hex');
const project = await call('POST', '/projects', {
  name: `Load test ${suffix}`,
  slug: `load-${suffix}`,
  environment: { name: 'stub', baseUrl: values.upstream },
});
if (values['max-concurrent']) {
  await call('PATCH', `/projects/${project.slug}`, {
    version: project.version,
    settings: { maxConcurrentCalls: Number(values['max-concurrent']) },
  });
}
await call('POST', `/projects/${project.slug}/tools/manual`, {
  method: 'GET',
  path: '/books/{bookId}',
  summary: 'Get one book by id',
  parameters: [{ name: 'bookId', in: 'path', required: true, type: 'string' }],
});

const keys = [];
for (let i = 0; i < Number(values.keys); i++) {
  const created = await call('POST', '/api-keys', {
    name: `load ${suffix} ${i + 1}`,
    projects: [{ projectId: project.id }],
    capabilities: ['mcp:tools:list', 'mcp:tools:call:read'],
  });
  keys.push(created.key);
}

// The wire name depends on naming settings: ask the server.
const listed = await fetch(`${api}/mcp/${project.slug}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-11-25',
    authorization: `Bearer ${keys[0]}`,
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
}).then((r) => r.json());
const tool = listed.result?.tools?.[0]?.name;
if (!tool) throw new Error(`tools/list returned no tool: ${JSON.stringify(listed)}`);

console.log(JSON.stringify({ slug: project.slug, tool, keys }, null, 2));
