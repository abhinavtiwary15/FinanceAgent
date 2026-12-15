const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createApp } = require('../../server/app');

const sha256 = v => createHash('sha256').update(v).digest('hex');

test('structured JSON request logger emits request_id, route, status, duration without PII, tokens, GSTINs, or amounts', async t => {
  const prevEnv = { ...process.env };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finagent-reqlog-'));
  const token = 'reqlog-secret-token-' + 'a'.repeat(16);
  const client = '27AAAAA0000A1Z5';

  Object.assign(process.env, {
    AUTH_MODE: 'token',
    DEMO_MODE: 'false',
    ACCESS_USERS_JSON: JSON.stringify([{ token_sha256: sha256(token), tenant: 'log-firm', clients: [client], user_id: 'ca-1', case_role: 'ca' }]),
    DECISIONFORGE_DATA_DIR: dir,
    DECISIONFORGE_IMPORT_DIR: path.join(dir, 'imports'),
    DECISIONFORGE_CASE_DIR: path.join(dir, 'cases'),
    DECISIONFORGE_REVIEW_DIR: path.join(dir, 'reviews'),
  });
  delete process.env.BIGQUERY_PROJECT_ID;

  const lines = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (line.trim().startsWith('{')) lines.push(line.trim());
    }
    return origWrite(chunk, ...rest);
  };

  const app = createApp({ skipAutoSeed: true });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    process.stdout.write = origWrite;
    app.locals.close?.();
    await new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
    process.env = prevEnv;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const res1 = await fetch(`${base}/api/v1/clients?search=Amount98765`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Request-Id': 'log-trace-1' },
  });
  assert.equal(res1.status, 200);

  const res2 = await fetch(`${base}/api/v1/close-members/${client}`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Request-Id': 'log-trace-2' },
  });
  assert.equal(res2.status, 200);

  const parsed = lines.map(line => JSON.parse(line));
  const log1 = parsed.find(entry => entry.request_id === 'log-trace-1');
  const log2 = parsed.find(entry => entry.request_id === 'log-trace-2');

  assert.ok(log1, 'Expected structured JSON log entry for log-trace-1');
  assert.equal(log1.method, 'GET');
  assert.equal(log1.route, '/api/v1/clients');
  assert.equal(log1.status, 200);
  assert.equal(typeof log1.duration_ms, 'number');
  assert.ok(log1.duration_ms >= 0);

  assert.ok(log2, 'Expected structured JSON log entry for log-trace-2');
  assert.equal(log2.route, '/api/v1/close-members/:client');
  assert.equal(log2.status, 200);

  const joined = lines.join('\n');
  assert.equal(joined.includes(token), false, 'Bearer token must not appear in structured logs');
  assert.equal(joined.includes(client), false, 'Client GSTIN must not appear in structured logs');
  assert.equal(joined.includes('Amount98765'), false, 'Search term / amount must not appear in structured logs');
});
