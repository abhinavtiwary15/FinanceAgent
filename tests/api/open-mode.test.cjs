const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { token, user, authenticated, demoClients } = require('../access-fixtures.cjs');
const { createApp } = require('../../server/app');
const { OPEN_DEMO_BANNER, OPEN_DEMO_CLIENTS } = require('../../server/config/open-demo');

const SNAPSHOT = {
  AUTH_MODE: process.env.AUTH_MODE,
  ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
  DEMO_MODE: process.env.DEMO_MODE,
  VERCEL: process.env.VERCEL,
  BIGQUERY_PROJECT_ID: process.env.BIGQUERY_PROJECT_ID,
  BIGQUERY_CREDENTIALS: process.env.BIGQUERY_CREDENTIALS,
  DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
  DECISIONFORGE_IMPORT_DIR: process.env.DECISIONFORGE_IMPORT_DIR,
  DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR,
  DECISIONFORGE_REVIEW_DIR: process.env.DECISIONFORGE_REVIEW_DIR,
  DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
  CASE_GMAIL_ACCESS_TOKEN: process.env.CASE_GMAIL_ACCESS_TOKEN,
  CASE_GMAIL_REFRESH_TOKEN: process.env.CASE_GMAIL_REFRESH_TOKEN,
  CASE_GMAIL_SENDER: process.env.CASE_GMAIL_SENDER,
  CASE_GMAIL_TENANT: process.env.CASE_GMAIL_TENANT,
  CASE_GMAIL_RECIPIENTS: process.env.CASE_GMAIL_RECIPIENTS,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(SNAPSHOT)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function startTempApp(t, envOverrides = {}, appOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-open-mode-'));
  restoreEnv();
  Object.assign(process.env, {
    VERCEL: '',
    DEMO_MODE: 'false',
    BIGQUERY_PROJECT_ID: '',
    BIGQUERY_CREDENTIALS: '',
    DECISIONFORGE_DATA_DIR: dir,
    DECISIONFORGE_IMPORT_DIR: '',
    DECISIONFORGE_CASE_DIR: '',
    DECISIONFORGE_REVIEW_DIR: '',
    ...envOverrides,
  });
  const app = createApp(appOptions);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.close?.();
    restoreEnv();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { base: 'http://127.0.0.1:' + server.address().port, dir };
}

test('AUTH_MODE=open refuses startup when ACCESS_USERS_JSON is non-empty', async t => {
  t.after(restoreEnv);
  restoreEnv();
  process.env.AUTH_MODE = 'open';
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'local', demoClients)]);
  assert.throws(() => createApp(), /AUTH_MODE=open.*ACCESS_USERS_JSON/);

  process.env.AUTH_MODE = 'invalid-mode';
  process.env.ACCESS_USERS_JSON = '';
  assert.throws(() => createApp(), /AUTH_MODE must be/);
});

test('token mode remains 401 by default and hides open-mode demo endpoints', async t => {
  const { base } = await startTempApp(t, {
    AUTH_MODE: '',
    ACCESS_USERS_JSON: JSON.stringify([user(token, 'local', demoClients, true)]),
  });
  for (const route of ['/api/session', '/api/clients', '/api/reconciliation', '/api/close-periods']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 401, route);
  }
  const infoRes = await fetch(base + '/api/demo/info', authenticated());
  assert.equal(infoRes.status, 403);
  const resetRes = await fetch(base + '/api/demo/reset', authenticated({ method: 'POST' }));
  assert.equal(resetRes.status, 403);
});

test('open mode serves core routes anonymously, denies admin routes, forces simulated mailbox, and supports reset', async t => {
  let seedCalls = 0;
  const externalFetches = [];
  const realFetch = global.fetch;
  t.mock.method(global, 'fetch', (url, opts) => {
    if (String(url).includes('gmail.googleapis.com') || String(url).includes('oauth2.googleapis.com')) {
      externalFetches.push(String(url));
      throw new Error('Gmail must never be called in open mode.');
    }
    return realFetch(url, opts);
  });

  const { base } = await startTempApp(t, {
    AUTH_MODE: 'open',
    ACCESS_USERS_JSON: '',
    CASE_GMAIL_ACCESS_TOKEN: 'dummy-access-token',
    CASE_GMAIL_SENDER: 'ca@example.test',
    CASE_GMAIL_TENANT: 'public-demo',
    CASE_GMAIL_RECIPIENTS: 'vendor@example.test',
  }, {
    seedDemo: async () => {
      seedCalls += 1;
      return { seeded_calls: seedCalls };
    },
  });

  const healthRes = await fetch(base + '/api/health');
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.auth_mode, 'open');

  const sessionRes = await fetch(base + '/api/session');
  assert.equal(sessionRes.status, 200);
  const session = await sessionRes.json();
  assert.equal(session.mode, 'open');
  assert.equal(session.tenant, 'public-demo');
  assert.equal(session.user_id, 'judge');
  assert.equal(session.demo_banner, OPEN_DEMO_BANNER);
  assert.deepEqual(session.clients, OPEN_DEMO_CLIENTS);

  const infoRes = await fetch(base + '/api/demo/info');
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json();
  assert.equal(info.simulated.mailbox, true);
  assert.equal(info.simulated.gmail_enabled, false);
  assert.equal(info.guardrails.upload_limit_bytes, 1024 * 1024);

  for (const route of [
    '/api/clients', '/api/reconciliation', '/api/analytics/risk-by-client',
    '/api/analytics/trend', '/api/vendor-summary', '/api/close-periods',
    '/api/import-exceptions', '/api/local-ready',
  ]) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200, route);
  }

  const ready = await (await fetch(base + '/api/local-ready')).json();
  assert.equal(ready.mailbox_configured, true);

  const cacheStats = await fetch(base + '/api/cache-stats');
  assert.equal(cacheStats.status, 403);

  // Upload limit tightened to 1 MiB in open mode
  const oversized = new FormData();
  oversized.append('file', new Blob(['x'.repeat(1024 * 1024 + 128)], { type: 'text/csv' }), 'large.csv');
  const uploadRes = await fetch(`${base}/api/purchase-register/upload?client_gstin=${OPEN_DEMO_CLIENTS[0]}`, {
    method: 'POST',
    body: oversized,
  });
  assert.equal(uploadRes.status, 413);

  // Create a close period, then reset demo state and confirm it is cleared & seed hook runs
  const createPeriod = await fetch(base + '/api/close-periods', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_gstin: OPEN_DEMO_CLIENTS[0],
      filing_period: '2026-03',
      owner_user_id: 'judge',
      reviewer_user_id: 'judge',
      due_date: '2026-04-15',
      expected_revision: 0,
    }),
  });
  assert.equal(createPeriod.status, 201);
  assert.equal((await (await fetch(base + '/api/close-periods')).json()).data.length, 1);

  const reset1 = await fetch(base + '/api/demo/reset', { method: 'POST' });
  assert.equal(reset1.status, 200);
  assert.equal(seedCalls, 1);
  assert.equal((await (await fetch(base + '/api/close-periods')).json()).data.length, 0);

  // Rate-limited resets (limit 5 per minute)
  for (let i = 0; i < 4; i++) {
    const okReset = await fetch(base + '/api/demo/reset', { method: 'POST' });
    assert.equal(okReset.status, 200);
  }
  const limited = await fetch(base + '/api/demo/reset', { method: 'POST' });
  assert.equal(limited.status, 429);
  assert.equal(externalFetches.length, 0);
});

test('open mode auto-seeds 500-row CSVs, quarantine exception, and 3 close scenarios on boot and reset', async t => {
  const { base } = await startTempApp(t, {
    AUTH_MODE: 'open',
    ACCESS_USERS_JSON: '',
  });

  const clientsRes = await fetch(base + '/api/clients');
  assert.equal(clientsRes.status, 200);
  const clients = await clientsRes.json();
  assert.equal(clients.length, 22);
  const totalInvoices = clients.reduce((sum, row) => sum + row.total_invoice_count, 0);
  assert.equal(totalInvoices, 509);

  const ledger = await (await fetch(base + '/api/reconciliation?source=local&limit=5')).json();
  assert.equal(ledger.total, 509);
  assert.equal(ledger.source, 'imported_locally');

  const vendors = await (await fetch(base + '/api/vendor-summary?source=local')).json();
  assert.ok(vendors.length > 50);

  const board = await (await fetch(base + '/api/close-periods')).json();
  assert.equal(board.data.length, 3);
  assert.equal(board.data[0].inputs.blocker, 'Missing GSTR-2B statement');
  assert.equal(board.data[1].cases[0].blocker, 'Internal preparer review');
  assert.equal(board.data[2].cases[0].blocker, 'Vendor follow-up needs approval');

  const quarantine = await (await fetch(base + '/api/import-exceptions')).json();
  assert.equal(quarantine.data.length, 1);

  const resetRes = await fetch(base + '/api/demo/reset', { method: 'POST' });
  assert.equal(resetRes.status, 200);
  const resetBody = await resetRes.json();
  assert.equal(resetBody.status, 'reset');
  assert.equal(resetBody.seeded_csv, true);
  assert.equal(resetBody.seeded_close_board, true);
  assert.equal((await (await fetch(base + '/api/reconciliation?source=local&limit=5')).json()).total, 509);
  assert.equal((await (await fetch(base + '/api/close-periods')).json()).data.length, 3);
});
