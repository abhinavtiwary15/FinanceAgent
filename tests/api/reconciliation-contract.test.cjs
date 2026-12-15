const { token, user, authenticated, demoClients } = require('../access-fixtures.cjs');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { BigQuery } = require('@google-cloud/bigquery');

const client = '29BBBBB1111B2Z6';
const vendor = '27AAAAA0000A1Z5';
const sameInvoice = [1, 2].map(number => ({
  reconciliation_id: String(number).repeat(64),
  invoice_number: 'PHASE2-1',
  client_gstin: number === 1 ? client : vendor,
  vendor_gstin: vendor,
  mismatch_type: 'AMOUNT_MISMATCH',
  risk_label: 'MEDIUM',
  pr_total_itc_claimed: number === 1 ? 180 : 450,
  b_itc_available: 45,
  itc_at_risk: number === 1 ? 180 : 450,
  result_count: 2,
}));
const [first, second] = sameInvoice;

function shape(body) {
  if (body === null) return null;
  if (Array.isArray(body)) return body.map(shape);
  if (typeof body === 'object') return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, shape(value)]));
  return typeof body;
}

function json(body) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

async function withEntry(entry, dataDir, action) {
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'local', [client, vendor], true)]);
  process.env.DEMO_MODE = 'false';
  process.env.BIGQUERY_CREDENTIALS = '{}';
  process.env.BIGQUERY_PROJECT_ID = 'fixture-project';
  process.env.BIGQUERY_DATASET = 'phase2_staging';
  delete process.env.VERCEL;
  process.env.DECISIONFORGE_IMPORT_DIR = dataDir;
  process.env.DECISIONFORGE_DATA_DIR = dataDir;
  delete require.cache[require.resolve(entry)];
  const app = require(entry);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    return await action(async (url, options) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + url, authenticated(options));
      return { status: response.status, body: await response.json() };
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function contract(request) {
  const result = {};
  async function check(url, status, options, label = url) {
    const response = await request(url, options);
    assert.equal(response.status, status, label);
    result[label] = { status, body: shape(response.body) };
    return response.body;
  }

  for (const route of ['/health', '/clients', '/benchmark', '/data-quality', '/analytics/risk-by-client',
    '/analytics/trend', '/vendor-summary', '/cache-stats', '/ready']) await check('/api' + route, 200);

  const page = await check('/api/reconciliation?limit=500', 200);
  assert.equal(page.limit, 100);
  assert.equal(page.total, 2);
  assert.ok(page.data.every(row => !Object.hasOwn(row, 'result_count')));

  for (const query of ['limit=nope', 'offset=-1', 'offset=100001', 'limit=1&limit=2', 'risk_label=wat']) {
    const bad = await check('/api/reconciliation?' + query, 400);
    assert.equal(bad.code, 'INVALID_QUERY');
  }

  for (const original of sameInvoice) {
    const id = original.reconciliation_id;
    const detail = await check('/api/reconciliation/detail?reconciliation_id=' + id, 200);
    assert.equal(detail.client_gstin, original.client_gstin);
    assert.equal(detail.pr_total_itc_claimed, original.pr_total_itc_claimed);
    const draft = await check('/api/communication/draft?reconciliation_id=' + id + '&lang=hi', 200);
    assert.match(draft.draft, new RegExp(String(original.pr_total_itc_claimed)));
  }

  const missing = '0'.repeat(64);
  await check('/api/reconciliation/detail?reconciliation_id=' + missing, 404);
  await check('/api/communication/draft?reconciliation_id=' + missing, 404);
  await check('/api/reconciliation/detail?invoice_number=PHASE2-1&vendor_gstin=' + vendor, 400);
  await check('/api/communication/draft?invoice_number=PHASE2-1&vendor_gstin=' + vendor, 400);
  await check('/api/clients', 400, json({}), 'POST /clients invalid');
  await check('/api/clients', 200, json({ client_gstin: client, client_name: 'Fixture' }), 'POST /clients');
  await check('/api/purchase-register/save-mapping', 400, json({}), 'POST /save-mapping invalid');
  const mapping = { invoice_number: 'Invoice', vendor_gstin: 'GSTIN', taxable_value: 'Taxable' };
  await check('/api/purchase-register/upload', 400, json({}), 'POST /upload invalid');
  const form = new FormData();
  form.append('file', new Blob(['Invoice,GSTIN,Taxable\nPHASE2-1,' + vendor + ',1000'], { type: 'text/csv' }), 'fixture.csv');
  const upload = await check('/api/purchase-register/upload?client_gstin=' + client, 201, { method: 'POST', body: form }, 'POST /upload');
  const scope = { client_gstin: client, import_id: upload.import_id, mapping };
  await check('/api/purchase-register/save-mapping', 200, json(scope), 'POST /save-mapping');
  await check('/api/purchase-register/ingest', 400, json({}), 'POST /ingest invalid');
  await check('/api/purchase-register/ingest', 404,
    json({ ...scope, import_id: '00000000-0000-0000-0000-000000000000' }), 'POST /ingest missing');
  const ingested = await check('/api/purchase-register/ingest', 202, json(scope), 'POST /ingest');
  assert.equal(ingested.summary.clean, 1);
  await check('/api/imports/' + upload.import_id + '?client_gstin=' + client, 200, undefined, 'GET /imports/:id');
  await check('/api/imports/' + upload.import_id + '/results?client_gstin=' + client, 409, undefined, 'GET /imports/:id/results');
  const gstr2b = new FormData();
  gstr2b.append('file', new Blob([JSON.stringify({ gstin: client, b2b: [] })], { type: 'application/json' }), 'statement.json');
  await check('/api/gstr2b/upload?client_gstin=' + client, 201, { method: 'POST', body: gstr2b }, 'POST /gstr2b/upload');
  return result;
}

function mockBigQuery(t) {
  return t.mock.method(BigQuery.prototype, 'query', async options => {
    const { query, params } = options;
    if (query.includes('WHERE reconciliation_id')) return [sameInvoice.filter(row => row.reconciliation_id === params.reconciliation_id)];
    if (query.includes('COUNT(*) OVER () AS result_count')) return [sameInvoice];
    if (query.includes('FROM `fixture-project.phase2_staging.reconciliation_summary_by_client`')) {
      return [[{ client_gstin: client, client_name: 'Fixture', total_invoice_count: 2, total_itc_at_risk: 630 }]];
    }
    if (query.includes('FROM `fixture-project.phase2_staging.data_quality_flags`')) {
      return [[{ client_gstin: client, flag_type: 'UNKNOWN_AMOUNT', reconciliation_id: 'a'.repeat(64) }]];
    }
    if (query.includes('GROUP BY vendor_gstin')) {
      return [[{ vendor_gstin: vendor, total_invoices: 2, total_itc_at_risk: 630 }]];
    }
    if (query.includes('GROUP BY filing_period')) return [[{ filing_period: '2026-03', total_itc_at_risk: 630 }]];
    if (query.includes('GROUP BY client_gstin')) return [[{ client_gstin: client, total_itc_at_risk: 630 }]];
    return [[]];
  });
}

test('L01 A02 shared entry route contract and distinct invoice details and drafts', async t => {
  process.env.GEMINI_API_KEY = 'unit-test-fixture';
  const realFetch = global.fetch;
  t.mock.method(global, 'fetch', (url, ...args) => String(url).startsWith('http://127.0.0.1:')
    ? realFetch(url, ...args) : Promise.reject(new Error('Gemini disabled by test')));
  mockBigQuery(t);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decisionforge-parity-'));
  const local = await withEntry('../../server.js', dataDir, contract);
  const hosted = await withEntry('../../api/index.js', await fs.mkdtemp(path.join(os.tmpdir(), 'decisionforge-parity-api-')), contract);
  assert.deepEqual(local, hosted);
  console.log('Parity:', Object.entries(local).map(([name, value]) => name + '=' + value.status).join(' | '));
  console.log('Same invoice and vendor by reconciliation ID:', first.client_gstin, first.pr_total_itc_claimed, second.client_gstin, second.pr_total_itc_claimed);
});

test('E03 validates and caps input, uses one ordered query, canonical keys, TTL and capacity', async t => {
  const query = mockBigQuery(t);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decisionforge-cache-'));
  await withEntry('../../api/index.js', dataDir, async request => {
    const firstPage = await request('/api/reconciliation?limit=500&offset=000&search=A&ignore=one');
    const samePage = await request('/reconciliation?ignored=two&search=a&limit=100');
    assert.deepEqual(firstPage, samePage);
    assert.equal(query.mock.callCount(), 1);
    assert.match(query.mock.calls[0].arguments[0].query, /ORDER BY .*itc_at_risk DESC, reconciliation_id LIMIT @limit OFFSET @offset/);
    assert.match(query.mock.calls[0].arguments[0].query, /fixture-project\.phase2_staging\.reconciliation_risk_ranked/);
    assert.equal(query.mock.calls[0].arguments[0].maximumBytesBilled, '1073741824');
    assert.equal(query.mock.calls[0].arguments[0].jobTimeoutMs, 15000);

    const { createReadCache } = require('../../server/middleware/read-cache');
    const cache = createReadCache(() => false);
    function read(input) {
      const response = { statusCode: 200, json(body) { return body; } };
      return cache.middleware({ method: 'GET', path: '/reconciliation', query: { search: input } },
        response, () => response.json({ input }));
    }
    for (let index = 0; index < 300; index++) read(String(index));
    assert.deepEqual(cache.stats(), { size: 256, max_entries: 256 });
    t.mock.method(Date, 'now', () => Number.MAX_SAFE_INTEGER - 1);
    assert.equal(cache.stats().size, 0);
    console.log('Query cap:', firstPage.body.limit, '| equivalent requests:', query.mock.callCount(),
      'query | cache 256 max then expired to', cache.stats().size);
  });
});
