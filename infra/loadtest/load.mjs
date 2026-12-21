#!/usr/bin/env node
// Open-model load generator for the MCP endpoint: requests start at a fixed
// rate whether or not earlier ones have finished (like many independent
// agents), so a slow server shows up as latency and errors, not as a lower
// send rate. Spreads requests round-robin over --targets (a stand-in for a
// load balancer) and over the seeded API keys.
//
//   node infra/loadtest/load.mjs --seed /tmp/loadtest-seed.json \
//     --targets http://127.0.0.1:3100,http://127.0.0.1:3101 \
//     --stages 50:20,100:20,200:20 --mode call --ips 1000 \
//     --pg-container specagentify-postgres-1 --pg-db specagentify_load
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);

const { values } = parseArgs({
  options: {
    seed: { type: 'string' },
    targets: { type: 'string', default: 'http://127.0.0.1:3100' },
    // rate:seconds, comma separated
    stages: { type: 'string', default: '50:20' },
    mode: { type: 'string', default: 'call' }, // call | list
    // How many of the seeded keys to rotate through (default: all).
    keys: { type: 'string' },
    // Distinct X-Forwarded-For addresses (needs TRUST_PROXY on the API); 0 = none.
    ips: { type: 'string', default: '0' },
    'timeout-ms': { type: 'string', default: '10000' },
    'max-inflight': { type: 'string', default: '5000' },
    'pg-container': { type: 'string' },
    'pg-db': { type: 'string', default: 'specagentify_load' },
    'pg-user': { type: 'string', default: 'specagentify' },
    label: { type: 'string', default: '' },
    out: { type: 'string' },
  },
});

if (!values.seed) {
  console.error('--seed <file> is required (output of seed.mjs)');
  process.exit(2);
}
const seed = JSON.parse(readFileSync(values.seed, 'utf8'));
const targets = values.targets.split(',').map((t) => t.trim().replace(/\/+$/, ''));
const keys = seed.keys.slice(0, values.keys ? Number(values.keys) : undefined);
const stages = values.stages.split(',').map((s) => {
  const [rate, seconds] = s.split(':').map(Number);
  if (!(rate > 0 && seconds > 0)) throw new Error(`Bad stage "${s}"`);
  return { rate, seconds };
});
const timeoutMs = Number(values['timeout-ms']);
const maxInflight = Number(values['max-inflight']);
const ips = Array.from(
  { length: Number(values.ips) },
  (_, i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`,
);

const body =
  values.mode === 'list'
    ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    : JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: seed.tool, arguments: { bookId: 'b-42' } },
      });

/** What a finished request counts as. */
function classify(status, json) {
  if (status !== 200) return `http_${status}`;
  if (!json) return 'bad_json';
  if (json.error) return `rpc_${json.error.code}`;
  if (json.result?.isError) {
    const text = json.result.content?.[0]?.text ?? '';
    return `tool_${/^([A-Z_]+):/.exec(text)?.[1] ?? 'ERROR'}`;
  }
  return 'ok';
}

const results = stages.map((stage) => ({
  ...stage,
  sent: 0,
  outcomes: {},
  latencies: [],
  pg: {
    maxConnections: 0,
    xactStart: null,
    xactEnd: null,
    insertedStart: null,
    insertedEnd: null,
  },
}));
let inflight = 0;
let counter = 0;

function count(stats, outcome) {
  stats.outcomes[outcome] = (stats.outcomes[outcome] ?? 0) + 1;
}

async function fire(stats) {
  if (inflight >= maxInflight) {
    count(stats, 'client_dropped');
    return;
  }
  const n = counter++;
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-11-25',
    authorization: `Bearer ${keys[n % keys.length]}`,
  };
  if (ips.length > 0) headers['x-forwarded-for'] = ips[n % ips.length];
  inflight++;
  const started = performance.now();
  try {
    const response = await fetch(`${targets[n % targets.length]}/mcp/${seed.slug}`, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    count(stats, classify(response.status, json));
  } catch (error) {
    count(stats, error?.name === 'TimeoutError' ? 'timeout' : 'net_error');
  } finally {
    stats.latencies.push(performance.now() - started);
    inflight--;
  }
}

async function pgSample() {
  if (!values['pg-container']) return undefined;
  try {
    const { stdout } = await run('docker', [
      'exec',
      values['pg-container'],
      'psql',
      '-U',
      values['pg-user'],
      '-d',
      values['pg-db'],
      '-Atc',
      `SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()),
              xact_commit + xact_rollback, tup_inserted
       FROM pg_stat_database WHERE datname = current_database()`,
    ]);
    const [connections, xact, inserted] = stdout.trim().split('|').map(Number);
    return { connections, xact, inserted };
  } catch {
    return undefined;
  }
}

const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();

const pending = new Set();
for (const stats of results) {
  const first = await pgSample();
  if (first) {
    stats.pg.xactStart = first.xact;
    stats.pg.insertedStart = first.inserted;
  }
  const sampler = setInterval(async () => {
    const sample = await pgSample();
    if (sample) {
      stats.pg.maxConnections = Math.max(stats.pg.maxConnections, sample.connections);
    }
  }, 1_000);
  const begin = performance.now();
  const durationMs = stats.seconds * 1000;
  process.stderr.write(`stage ${stats.rate} req/s for ${stats.seconds} s ... `);
  await new Promise((resolve) => {
    const tick = setInterval(() => {
      const elapsed = Math.min(performance.now() - begin, durationMs);
      const due = Math.floor((stats.rate * elapsed) / 1000);
      while (stats.sent < due) {
        stats.sent++;
        const p = fire(stats);
        pending.add(p);
        void p.finally(() => pending.delete(p));
      }
      if (elapsed >= durationMs) {
        clearInterval(tick);
        resolve();
      }
    }, 2);
  });
  clearInterval(sampler);
  const last = await pgSample();
  if (last) {
    stats.pg.xactEnd = last.xact;
    stats.pg.insertedEnd = last.inserted;
  }
  process.stderr.write(`sent ${stats.sent}, in flight ${inflight}\n`);
}
await Promise.allSettled([...pending]);
loopDelay.disable();

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const round = (v) => (v === null ? null : Math.round(v));
const summary = results.map((s) => {
  const sorted = [...s.latencies].sort((a, b) => a - b);
  const ok = s.outcomes.ok ?? 0;
  const delta = (end, start) =>
    end !== null && start !== null ? round((end - start) / s.seconds) : null;
  return {
    rate: s.rate,
    seconds: s.seconds,
    sent: s.sent,
    ok,
    okPerSecond: round(ok / s.seconds),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted[sorted.length - 1] ?? null),
    outcomes: s.outcomes,
    pgMaxConnections: s.pg.maxConnections || null,
    pgTransactionsPerSecond: delta(s.pg.xactEnd, s.pg.xactStart),
    pgRowsInsertedPerSecond: delta(s.pg.insertedEnd, s.pg.insertedStart),
  };
});

const report = {
  label: values.label,
  mode: values.mode,
  targets: targets.length,
  keys: keys.length,
  ips: ips.length,
  generatorLoopDelayP99Ms: round(loopDelay.percentile(99) / 1e6),
  stages: summary,
};

console.table(
  summary.map((s) => ({
    'req/s': s.rate,
    sent: s.sent,
    'ok/s': s.okPerSecond,
    'p50 ms': s.p50,
    'p95 ms': s.p95,
    'p99 ms': s.p99,
    'max ms': s.max,
    other: Object.entries(s.outcomes)
      .filter(([k]) => k !== 'ok')
      .map(([k, v]) => `${k}=${v}`)
      .join(' '),
    'pg conns': s.pgMaxConnections,
    'pg tx/s': s.pgTransactionsPerSecond,
  })),
);
console.log(`generator event-loop delay p99: ${report.generatorLoopDelayP99Ms} ms`);
if (values.out) writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
