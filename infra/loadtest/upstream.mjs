#!/usr/bin/env node
// Stub upstream API for the MCP load test: answers GET /books/:id after a
// fixed delay, so tool calls exercise the real outbound path without looping
// back into the API under test.
//
//   node infra/loadtest/upstream.mjs --port 4100 --latency-ms 20
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4100' },
    'latency-ms': { type: 'string', default: '20' },
  },
});
const latencyMs = Number(values['latency-ms']);

const server = createServer((req, res) => {
  const match = /^\/books\/([^/?]+)/.exec(req.url ?? '');
  setTimeout(() => {
    if (req.method !== 'GET' || !match) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: decodeURIComponent(match[1]),
        title: 'Load Testing in Practice',
        author: 'A. Writer',
        priceCents: 2599,
        inStock: 12,
      }),
    );
  }, latencyMs);
});
server.keepAliveTimeout = 30_000;
server.listen(Number(values.port), '127.0.0.1', () => {
  console.log(`stub upstream on http://127.0.0.1:${values.port} (${latencyMs} ms)`);
});
