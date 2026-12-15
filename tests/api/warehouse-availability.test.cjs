
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { BigQuery } = require('@google-cloud/bigquery');
const { createApp } = require('../../server/app');
const { openImportStore } = require('../../server/stores/import-store');
const { token, user, authenticated } = require('../access-fixtures.cjs');

const tenant = 'warehouse-scope-test';
const gstin = '29AAAAA0000A1Z5';
const vendor = '29BBBBB0000B1Z5';
const period = '2026-03';
const analytics = ['/analytics/risk-by-client', '/analytics/trend', '/vendor-summary'];
const exportsList = ['ledger', 'detailed', 'summary', 'compliance', 'quality'];

function populate(directory) {
  const store = openImportStore(path.join(directory, 'local-imports'), tenant);
  try {
    const purchase = store.stage(gstin, 'pr', {}, 'synthetic');
    const statement = store.stage(gstin, 'gstr2b', {}, 'synthetic');
    store.commit(gstin, purchase.id, [], { filing_period: period, quality_flags: [{
      client_gstin: gstin, flag_type: 'INVALID_GSTIN', explanation: 'Synthetic GSTIN flag',
    }] }, false);
    store.commit(gstin, statement.id, [], { filing_period: period }, false);
    const run = store.claim();
    assert.equal(store.finish(run.id, run.lease, { rows: [{
      client_gstin: gstin, vendor_gstin: vendor, vendor_name: 'Synthetic Vendor',
      reconciliation_id: '1'.repeat(64), invoice_number: 'SYNTHETIC-1',
      filing_period: period, mismatch_type: 'MISSING_IN_2B', risk_label: 'HIGH', itc_at_risk: 250,
    }] }, null), true);
  } finally {
    store.close();
  }
}

async function fixture(t, { configured = false, populated = false } = {}) {
  const prev = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't060-warehouse-'));
  Object.assign(process.env, {
    AUTH_MODE: 'token', ACCESS_USERS_JSON: JSON.stringify([user(token, tenant, [gstin])]),
    DECISIONFORGE_TENANT: tenant, DECISIONFORGE_DATA_DIR: dir,
    DECISIONFORGE_IMPORT_DIR: '', DECISIONFORGE_CASE_DIR: '', DECISIONFORGE_REVIEW_DIR: '',
    DECISIONFORGE_INTAKE_ORIGIN: '', GEMINI_API_KEY: '',
    CASE_GMAIL_TENANT: '', CASE_GMAIL_SENDER: '', CASE_GMAIL_ACCESS_TOKEN: '',
    VERCEL: '', DEMO_MODE: 'false',
    BIGQUERY_PROJECT_ID: configured ? 'synthetic-warehouse' : '',
    BIGQUERY_CREDENTIALS: configured ? '{}' : '',
  });
  const query = t.mock.method(BigQuery.prototype, 'query', async () => {
    throw new Error('Synthetic warehouse outage');
  });
  let server;
  let app;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    app?.locals.close?.();
    process.env = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  if (populated) populate(dir);
  app = createApp();
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function get(route) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + route, authenticated());
    const body = await response.json();
    console.log('HTTP', route, response.status, body.code ?? body.coverage ?? body.source ?? 'array',
      Array.isArray(body) ? body.length : body.total ?? body.data?.length ?? '');
    return { status: response.status, body };
  }
  return { get, query };
}

for (const populated of [false, true]) {
  test('ISS-003 no warehouse serves ' + (populated ? 'populated' : 'empty') + ' local quality, analytics and exports', async t => {
    const { get, query } = await fixture(t, { populated });
    const count = Number(populated);
    const quality = await get('/data-quality');
    for (const path of analytics) {
      const result = await get(path);
      assert.equal(result.status, 200);
      assert.equal(result.body.length, count);
    }
    const snapshots = new Map();
    for (const type of exportsList) snapshots.set(type, await get('/exports?type=' + type));
    assert.equal(quality.status, 200);
    assert.equal(quality.body.coverage, 'local_only');
    assert.equal(quality.body.data.length, count);
    if (populated) assert.equal(quality.body.data[0].validation_error, 'Synthetic GSTIN flag');
    for (const [type, snapshot] of snapshots) {
      assert.equal(snapshot.status, 200, type);
      assert.equal(snapshot.body.source, 'imported_locally', type);
      assert.equal(snapshot.body.total, count, type);
    }
    assert.equal((await get('/exports?type=ledger&source=bigquery')).status, 503);
    assert.equal((await get('/data-quality?source=bigquery')).status, 503);
    assert.equal(query.mock.callCount(), 0);
  });
}

test('ISS-003 configured warehouse outage returns 503 even with local flags', async t => {
  const { get, query } = await fixture(t, { configured: true, populated: true });
  const checks = ['/data-quality', ...analytics, '/exports?type=ledger'];
  const results = [];
  for (const route of checks) results.push(await get(route));
  for (const [index, result] of results.entries()) {
    assert.equal(result.status, 503, checks[index]);
    assert.equal(result.body.code, 'DATA_SOURCE_UNAVAILABLE', checks[index]);
  }
  assert.equal(query.mock.callCount(), checks.length);
  const local = await get('/data-quality?source=local');
  assert.equal(local.status, 200);
  assert.equal(local.body.data.length, 1);
});

