#!/usr/bin/env node
// Recomputes every client-side number quoted in the article from the raw result files
// and checks that the article text contains it.
//   node scripts/verify-article.mjs <path to article.md>
import { readFileSync } from 'node:fs';

const article = readFileSync(process.argv[2], 'utf8');
const load = (name, kind) => JSON.parse(readFileSync(`results/${name}-${kind}.json`, 'utf8')).samples;
const events = (name) => readFileSync(`results/${name}-events.log`, 'utf8').trim().split('\n')
  .map((line) => ({ at: Date.parse(line.slice(0, 24)), text: line.slice(25) }));
const updateStart = (name) => events(name).find((e) => e.text.startsWith('update started')).at;
const fmt = (n) => n.toLocaleString('en-US');
const sec = (ms) => (ms / 1000).toFixed(1);

const checks = [];
const expect = (label, value) => checks.push([label, String(value), article.includes(String(value))]);

function failures(name) {
  const short = load(name, 'short');
  const long = load(name, 'long');
  const t0 = updateStart(name);
  const bad = short.filter((s) => s.status !== 200);
  const out = { short: short.length, long: long.length, shortFailed: bad.length, longFailed: long.filter((s) => s.status !== 200).length, t0 };
  if (bad.length) {
    out.first = sec(bad[0].at - t0);
    out.last = sec(bad.at(-1).at - t0);
    out.window = short.filter((s) => s.at >= bad[0].at && s.at <= bad.at(-1).at).length;
    out.seconds = (bad.at(-1).at - bad[0].at) / 1000;
    out.share = ((100 * bad.length) / out.window).toFixed(2);
    out.perSecond = (bad.length / out.seconds).toFixed(1);
    const lat = bad.map((s) => s.ms).sort((a, b) => a - b);
    out.p50 = lat[Math.floor(lat.length / 2)];
  }
  return { ...out, samples: short };
}

// Test 1
{
  const r = failures('e1-switch');
  expect('e1 short sent', fmt(r.short));
  expect('e1 long sent', r.long);
  expect('e1 failures are zero', r.shortFailed + r.longFailed === 0 ? '**0**' : 'MISMATCH');
  const firstV2 = r.samples.find((s) => s.v === 'v2');
  const lastV1 = [...r.samples].reverse().find((s) => s.v === 'v1');
  expect('e1 first v2', `${sec(firstV2.at - r.t0)} s`);
  expect('e1 last v1', `${sec(lastV1.at - r.t0)} s`);
  const lastLongV1 = [...load('e1-switch', 'long')].reverse().find((s) => s.v === 'v1');
  expect('e1 last long v1 start', `${sec(lastLongV1.at - r.t0)} s`);
}
// Test 2
{
  const r = failures('e2-canary');
  const first = r.samples.find((s) => s.v === 'v3');
  const after = r.samples.filter((s) => s.at >= first.at);
  const canary = after.filter((s) => s.v === 'v3').length;
  expect('e2 short sent', fmt(r.short));
  expect('e2 first canary', `${sec(first.at - r.t0)} s`);
  expect('e2 requests after', fmt(after.length));
  expect('e2 canary count', canary);
  expect('e2 share', `${((100 * canary) / after.length).toFixed(2)}%`);
  let run = 0; let longest = 0;
  for (const s of after) { run = s.v === 'v3' ? run + 1 : 0; longest = Math.max(longest, run); }
  expect('e2 longest run', `| ${longest} |`);
}
// Test 3
{
  const r = failures('e3-broken');
  expect('e3 short failed', fmt(r.shortFailed));
  expect('e3 window', fmt(r.window));
  expect('e3 first 502', `${r.first} s`);
  expect('e3 outage seconds', `**${Math.round(r.seconds)} seconds**`);
  expect('e3 long failed', `| ${r.longFailed} |`);
  expect('e3 p50', `${r.p50} ms`);
  expect('e3 per second', r.perSecond);
}
// Test 4
{
  const r = failures('e4-guarded');
  expect('e4 short failed', `**${r.shortFailed}**`);
  expect('e4 share', `${Number(r.share).toFixed(1)}%`);
  expect('e4 first', `| ${r.first} | first 502`);
  expect('e4 last', `| ${r.last} | last 502`);
  expect('e4 seconds', `${Math.round(r.seconds)} s`);
  expect('e4 long failed', `| 69 | ${r.longFailed} |`);
  expect('e4 per second', `**${r.perSecond}**`);
}
// Test 5
{
  const r = failures('e5-single-guarded');
  expect('e5 short failed', fmt(r.shortFailed));
  expect('e5 first', `| ${r.first} | first 502`);
  expect('e5 last', `| ${r.last} | last 502`);
  expect('e5 seconds', `| ${Math.round(r.seconds)} |`);
  expect('e5 per second', r.perSecond);
}
// Test 6 (e8)
{
  const r = failures('e8-error500');
  expect('e8 failed and window', `${r.shortFailed} of the ${fmt(r.window)} short requests`);
  expect('e8 share', `${r.share}%`);
  expect('e8 first', `| ${r.first} | first 500`);
  expect('e8 last', `| ${r.last} | last 500`);
  expect('e8 seconds', `${Math.round(r.seconds)} seconds`);
}
// Alarm-window test (e6) and promotion (e7)
{
  const r = failures('e6-while-alarm');
  expect('e6 all answered', r.shortFailed === 0 ? `all ${fmt(r.short)} sent` : 'MISMATCH');
  const p = failures('e7-promote');
  expect('e7 sent, none failed', p.shortFailed === 0 ? `Of ${fmt(p.short)} short requests, none failed` : 'MISMATCH');
  const lastV2 = [...p.samples].reverse().find((s) => s.v === 'v2');
  expect('e7 last old version', `${sec(lastV2.at - p.t0)} seconds`);
}
// Totals
{
  let total = 0;
  for (const n of ['e1-switch', 'e2-canary', 'e3-broken', 'e4-guarded', 'e5-single-guarded', 'e6-while-alarm', 'e7-promote', 'e8-error500']) {
    total += load(n, 'short').length + load(n, 'long').length;
  }
  expect('total requests', fmt(total));
}

let failed = 0;
for (const [label, value, ok] of checks) {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'MISS'} ${label.padEnd(28)} ${value}`);
}
console.log(failed ? `${failed} value(s) not found in the article` : `all ${checks.length} values found in the article`);
process.exit(failed ? 1 : 0);
