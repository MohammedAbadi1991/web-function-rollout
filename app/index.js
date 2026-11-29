'use strict';
// A small HTTP API for a Lambda Web Function. No dependencies.
// Lambda sets AWS_LAMBDA_HTTP_ENDPOINT to the host:port the server must listen on.
// Run it locally with: AWS_LAMBDA_HTTP_ENDPOINT=127.0.0.1:3000 node index.js
//
// Two environment variables come from the revision:
//   APP_VERSION  a label that every response carries, so a client can tell revisions apart
//   FAULT        none | crash | error500   (a deliberately broken release, for the tests)

const http = require('node:http');
const crypto = require('node:crypto');

const version = process.env.APP_VERSION || 'dev';
const fault = process.env.FAULT || 'none';
const envId = crypto.randomBytes(4).toString('hex'); // one value per execution environment
const bootedAt = Date.now();

if (fault === 'crash') {
  // The kind of bug that passes a build and fails on start: a missing setting, a bad import.
  console.error(`version ${version}: required setting DATABASE_URL is missing, exiting`);
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (value, fallback, max) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : fallback;
};

async function route(url) {
  const base = { v: version, env: envId, ageMs: Date.now() - bootedAt };
  if (url.pathname === '/') return [200, { ...base, route: 'hello' }];
  if (url.pathname === '/io') {
    // Stands in for a database or downstream call: wall-clock time, almost no CPU.
    const ms = clamp(url.searchParams.get('ms'), 200, 25000);
    await sleep(ms);
    if (fault === 'error500') throw new Error(`version ${version}: cannot read property of undefined`);
    return [200, { ...base, route: 'io', waitedMs: ms }];
  }
  return [404, { ...base, error: 'not found' }];
}

const server = http.createServer(async (req, res) => {
  let status = 500;
  let body = { v: version, env: envId, error: 'internal error' };
  try {
    [status, body] = await route(new URL(req.url, 'http://localhost'));
  } catch (err) {
    console.error(err.message);
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
});

const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT || '127.0.0.1:3000').split(':');
server.listen(Number(port), host, () => console.log(`version ${version} listening on ${host}:${port}`));

// Lambda sends SIGTERM before it removes an environment and allows about one second.
process.on('SIGTERM', () => {
  console.log(`version ${version} env ${envId}: SIGTERM after ${Date.now() - bootedAt} ms`);
  server.close(() => process.exit(0));
});
