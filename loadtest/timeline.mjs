#!/usr/bin/env node
// Turns one experiment's result files into a timeline relative to the stack update.
//   node loadtest/timeline.mjs e1-switch [bucketSeconds]

import { existsSync, readFileSync } from 'node:fs';

const name = process.argv[2];
const bucketSeconds = Number(process.argv[3] || 10);
if (!name) throw new Error('usage: timeline.mjs <experiment name> [bucket seconds]');

const events = readFileSync(`results/${name}-events.log`, 'utf8').trim().split('\n')
  .map((line) => ({ at: Date.parse(line.slice(0, 24)), text: line.slice(25) }));
const updateStart = events.find((e) => e.text.startsWith('update started')).at;
const updateEnd = events.find((e) => e.text.startsWith('update finished')).at;
const rel = (ms) => ((ms - updateStart) / 1000).toFixed(1);

console.log(`## ${name}`);
for (const e of events) console.log(`${rel(e.at).padStart(7)} s  ${e.text}`);

const outcome = (s) => (s.status === 200 ? s.v : `${s.status || s.error}${s.errorType ? ' ' + s.errorType : ''}`);
const pct = (list, p) => (list.length ? list[Math.min(list.length - 1, Math.floor((p / 100) * list.length))] : null);

for (const kind of ['short', 'long']) {
  const file = `results/${name}-${kind}.json`;
  if (!existsSync(file)) continue;
  const { samples } = JSON.parse(readFileSync(file, 'utf8'));
  const outcomes = [...new Set(samples.map(outcome))].sort();
  console.log(`\n### ${kind} requests: ${samples.length}`);

  // Per outcome: how many, first and last start time relative to the update.
  for (const o of outcomes) {
    const list = samples.filter((s) => outcome(s) === o);
    console.log(`${o.padEnd(42)} ${String(list.length).padStart(6)}  first ${rel(list[0].at).padStart(7)} s  last ${rel(list.at(-1).at).padStart(7)} s`);
  }

  // Latency of successful requests before, during and after the update.
  const phases = {
    before: (s) => s.at < updateStart,
    during: (s) => s.at >= updateStart && s.at <= updateEnd,
    after: (s) => s.at > updateEnd,
  };
  for (const [phase, test] of Object.entries(phases)) {
    const ok = samples.filter((s) => test(s) && s.status === 200).map((s) => s.ms).sort((a, b) => a - b);
    const all = samples.filter(test).length;
    console.log(`${phase.padEnd(7)} ${String(all).padStart(6)} requests, ${String(all - ok.length).padStart(4)} not 200, latency p50 ${pct(ok, 50)} ms, p99 ${pct(ok, 99)} ms, max ${ok.at(-1) ?? null} ms`);
  }

  // Environments per version.
  const environments = {};
  for (const s of samples) if (s.env) (environments[s.v] ||= new Set()).add(s.env);
  console.log('environments: ' + Object.entries(environments).map(([v, set]) => `${v}=${set.size}`).join(', '));

  if (kind === 'short') {
    console.log(`\n| seconds from update | ${outcomes.join(' | ')} | slowest (ms) |`);
    console.log(`|---|${outcomes.map(() => '---').join('|')}|---|`);
    const first = Math.floor((samples[0].at - updateStart) / 1000 / bucketSeconds);
    const last = Math.floor((samples.at(-1).at - updateStart) / 1000 / bucketSeconds);
    for (let b = first; b <= last; b++) {
      const list = samples.filter((s) => Math.floor((s.at - updateStart) / 1000 / bucketSeconds) === b);
      if (!list.length) continue;
      const cells = outcomes.map((o) => list.filter((s) => outcome(s) === o).length || '');
      console.log(`| ${b * bucketSeconds} to ${(b + 1) * bucketSeconds} | ${cells.join(' | ')} | ${Math.max(...list.map((s) => s.ms))} |`);
    }
  }
}
