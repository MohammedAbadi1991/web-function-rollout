#!/usr/bin/env node
// Prices what the Web Function used during a time window, from its CloudWatch metrics.
//   node scripts/cost.mjs --start 2026-11-29T09:50:00Z --end 2026-11-29T10:30:00Z wf-rollout
// Prices: US East (N. Virginia), Arm, from the AWS Price List API on 2026-11-29.
import { execFileSync } from 'node:child_process';

const PRICE = { request: 0.30 / 1e6, vcpuSecond: 0.0000276944, gbSecond: 0.0000036667 };
const argv = process.argv.slice(2);
const opt = {};
const names = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i];
  else names.push(argv[i]);
}
if (!opt.start || !opt.end || names.length === 0) throw new Error('usage: cost.mjs --start <ISO time> --end <ISO time> <function name>...');

function stat(namespace, metric, dims, statistic) {
  const out = JSON.parse(execFileSync('aws', ['cloudwatch', 'get-metric-statistics', '--namespace', namespace, '--metric-name', metric,
    '--dimensions', ...Object.entries(dims).map(([k, v]) => `Name=${k},Value=${v}`), '--start-time', opt.start, '--end-time', opt.end,
    '--period', '60', '--statistics', statistic, '--output', 'json'], { encoding: 'utf8' }));
  return out.Datapoints.map((d) => d[statistic]);
}
const sum = (values) => values.reduce((n, v) => n + v, 0);

let total = 0;
for (const name of names) {
  const requests = sum(stat('AWS/Lambda/Web', 'ExecutedRequests', { FunctionName: name, EndpointName: 'live' }, 'Sum'));
  const errors = sum(stat('AWS/Lambda/Web', 'HTTPResponseStatusClass5XX', { FunctionName: name, EndpointName: 'live' }, 'Sum'));
  const cpuSeconds = sum(stat('AWS/Lambda/Web', 'EnvironmentCPUTime', { FunctionName: name }, 'Sum')) / 1000;
  const aliveSeconds = sum(stat('AWS/Lambda/Web', 'EnvironmentActiveTime', { FunctionName: name }, 'Sum')) / 1000;
  const memoryMb = Math.max(0, ...stat('AWS/Lambda/Web', 'EnvironmentMaxMemoryUsage', { FunctionName: name }, 'Maximum'));
  // Upper bound for memory: every environment priced at the highest peak seen, for its whole life.
  const cost = requests * PRICE.request + cpuSeconds * PRICE.vcpuSecond + (memoryMb / 1024) * aliveSeconds * PRICE.gbSecond;
  total += cost;
  console.log(`${name}: ${requests} executed requests, ${errors} responses with 5xx, ${cpuSeconds.toFixed(1)} vCPU-seconds, ` +
    `${(aliveSeconds / 60).toFixed(1)} environment-minutes, peak ${memoryMb} MB, about $${cost.toFixed(4)}`);
}
console.log(`total: about $${total.toFixed(4)}`);
