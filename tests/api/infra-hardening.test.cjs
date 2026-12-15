const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

test('Dockerfile runs as non-root user and CI enforces contract:check, pip-audit, and Docker healthcheck', () => {
  const dockerfile = fs.readFileSync('Dockerfile', 'utf8');
  assert.match(dockerfile, /^USER\s+(?!root\b)[a-z0-9_-]+/im, 'Dockerfile must switch to a non-root USER');
  assert.match(dockerfile, /\/tmp\/decisionforge-data/, 'Dockerfile must configure writable data dir');

  const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /cache:\s*npm/);
  assert.match(ci, /cache:\s*pip/);
  assert.match(ci, /npm run contract:check/);
  assert.match(ci, /pip_audit|pip-audit/);
  assert.match(ci, /docker build/);
  assert.match(ci, /\/api\/v1\/health|\/api\/health/);
});
