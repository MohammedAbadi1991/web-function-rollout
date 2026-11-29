#!/usr/bin/env node
// Load generator with no dependencies (Node.js 22+). It sends requests at a fixed
// rate and records, for every request, when it started, the HTTP status, the
// latency, and which app version and execution environment answered.
//
//   node loadtest/run.mjs --url https://... --path "/io?ms=200" --rps 20 --duration 300 --out results/switch.json
//
// Stop it early with Ctrl+C or by creating the file named by --stop-file: it then
// waits for requests in flight and still writes the result file.

import { existsSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => (cur.startsWith('--') ? [...acc, [cur.slice(2), all[i + 1]]] : acc), []),
);
const base = (args.url || '').replace(/\/$/, '');
const path = args.path || '/';
const rps = Number(args.rps || 10);
const duration = Number(args.duration || 60);
const timeoutMs = Number(args.timeout || 35000);
if (!base) throw new Error('--url is required');

const samples = [];
let stopping = false;
process.on('SIGINT', () => { stopping = true; });

async function one() {
  const t0 = performance.now();
  const sample = { at: Date.now(), status: 0, ms: 0, v: null, env: null };
  try {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(timeoutMs) });
    sample.status = res.status;
    const errorType = res.headers.get('lambda-web-error-type');
    if (errorType) sample.errorType = errorType;
    const text = await res.text();
    try {
      const body = JSON.parse(text);
      sample.v = body.v ?? null;
      sample.env = body.env ?? null;
    } catch { /* platform error pages are not JSON */ }
  } catch (err) {
    sample.error = err.cause?.code || err.name;
  }
  sample.ms = Math.round(performance.now() - t0);
  samples.push(sample);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const startedAt = Date.now();
const total = Math.round(rps * duration);
const pending = [];
for (let i = 0; i < total && !stopping; i++) {
  const wait = startedAt + (i * 1000) / rps - Date.now();
  if (wait > 0) await sleep(wait);
  if (args['stop-file'] && i % rps === 0 && existsSync(args['stop-file'])) break;
  pending.push(one());
}
await Promise.all(pending);

samples.sort((a, b) => a.at - b.at);
const count = (list, key) => list.reduce((acc, s) => ((acc[key(s)] = (acc[key(s)] || 0) + 1), acc), {});
const outcome = (s) => (s.status === 200 ? `200 ${s.v}` : `${s.status || s.error}${s.errorType ? ' ' + s.errorType : ''}`);
const latencies = samples.filter((s) => s.status === 200).map((s) => s.ms).sort((a, b) => a - b);
const pct = (p) => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] : null);

const summary = {
  url: base, path, rps,
  startedAt: new Date(startedAt).toISOString(),
  endedAt: new Date().toISOString(),
  requests: samples.length,
  outcomes: count(samples, outcome),
  environments: Object.keys(count(samples.filter((s) => s.env), (s) => `${s.v}/${s.env}`)).length,
  latencyMs: { p50: pct(50), p90: pct(90), p99: pct(99), max: latencies.at(-1) ?? null },
};
console.log(JSON.stringify(summary, null, 2));
if (args.out) writeFileSync(args.out, JSON.stringify({ summary, samples }));
