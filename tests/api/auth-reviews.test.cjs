const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { BigQuery } = require('@google-cloud/bigquery');
const { token, user, authenticated, demoClients } = require('../access-fixtures.cjs');

const [a, b] = demoClients;
const beta = 'decisionforge-test-token-beta';
const ids = ['a'.repeat(64), 'b'.repeat(64)];
const rows = [a, b].map((client_gstin, index) => ({
  client_gstin, reconciliation_id: ids[index], invoice_number: 'SAME-INVOICE', vendor_gstin: '19LMSRZ0438H4ZC',
  mismatch_type: 'MISSING_IN_2B', risk_label: 'HIGH', itc_at_risk: (index + 1) * 100, total_risk: (index + 1) * 100,
}));

function appFactory() {
  if (!process.env.DF_PHASE5_BASELINE) return require('../../server/app').createApp;
  const load = name => {
    const filename = require.resolve('../../server/' + name);
    const original = new Module(filename, module);
    original.filename = filename;
    original.paths = Module._nodeModulePaths(path.dirname(filename));
    if (name === 'app') {
      const defaultRequire = original.require.bind(original);
      original.require = request => ['./read-contract', './import-routes'].includes(request) ? load(request.slice(2)) : defaultRequire(request);
    }
    original._compile(execFileSync('git', ['show', 'f73688a:server/' + name + '.js'], { encoding: 'utf8' }), filename);
    return original.exports;
  };
  return load('app').createApp;
}

async function listen(app, run) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(async (route, key, body) => {
      const init = body ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {};
      const response = await fetch('http://127.0.0.1:' + server.address().port + route, key ? authenticated(init, key) : init);
      return { status: response.status, retry: response.headers.get('retry-after'),
        body: await response.json().catch(() => null) };
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('F01 F03 G03 L02 authenticate all routes, isolate tenants, persist authorized reviews and probe readiness', async t => {
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'firmA', [a]), user(beta, 'firmB', [b], true)]);
  process.env.DEMO_MODE = 'false';
  process.env.BIGQUERY_PROJECT_ID = 'fixture-project';
  process.env.BIGQUERY_CREDENTIALS = '{}';
  process.env.GEMINI_API_KEY = 'fixture-gemini-key';
  process.env.DECISIONFORGE_TENANT = 'firmA';
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-phase5-'));
  process.env.DECISIONFORGE_DATA_DIR = directory;
  process.env.DECISIONFORGE_REVIEW_DIR = directory;
  delete process.env.VERCEL;
  let outage = false;
  const query = t.mock.method(BigQuery.prototype, 'query', async ({ query, params = {} }) => {
    if (outage) throw new Error('fixture offline');
    const allowed = rows.filter(row => (params.authorized_clients || [a, b]).includes(row.client_gstin));
    if (query.includes('WHERE reconciliation_id')) return [allowed.filter(row => row.reconciliation_id === params.reconciliation_id)];
    if (query.includes('COUNT(*) OVER')) return [allowed.map(row => ({ ...row, result_count: allowed.length }))];
    if (query.includes('GROUP BY vendor_gstin')) return [[{ vendor_gstin: rows[0].vendor_gstin, total_invoices: allowed.length }]];
    if (query.includes('GROUP BY filing_period')) return [[{ mismatch_count: allowed.length }]];
    if (query.includes('client_registry')) return [[]];
    return [allowed];
  });
  const createApp = appFactory();
  const posted = { reconciliation_id: ids[0], status: 'escalated', note: 'दस्तावेज़ जाँचें' };
  const detail = '/api/reconciliation/detail?reconciliation_id=';
  await listen(createApp(), async request => {
    const anonymous = await Promise.all(['/api/health', '/api/clients', '/api/cache-stats', '/api/ready', '/unknown-non-api', '/api/imports/foo']
      .map(route => request(route)));
    console.log('Anonymous health, clients, cache, ready, non-api and import:', anonymous.map(result => result.status).join(', '));
    assert.deepEqual(anonymous.map(result => result.status), [200, 401, 401, 401, 404, 401]);
    assert.equal((await request('/.env')).status, 404);
    const aPage = await request('/api/reconciliation', token);
    const bPage = await request('/api/reconciliation', beta);
    assert.deepEqual(aPage.body.data.map(row => row.client_gstin), [a]);
    assert.deepEqual(bPage.body.data.map(row => row.client_gstin), [b]);
    assert.equal(aPage.body.total, 1);
    assert.equal(bPage.body.total, 1);
    const failures = await Promise.all([
      request('/api/reconciliation?client_gstin=' + b, token),
      request(detail + ids[1], token),
      request('/api/communication/draft?reconciliation_id=' + ids[1], token),
      request('/api/clients', token, { client_gstin: b, client_name: 'Should not exist' }),
      request('/api/purchase-register/ingest', token, { client_gstin: b, import_id: 'bad' }),
      request('/api/reconciliation/review', beta, posted),
      request('/api/reconciliation/review?reconciliation_id=' + ids[0], beta),
      request('/api/cache-stats', token),
    ]);
    console.log('Cross-tenant list, detail, draft, onboard, import, review write/read, cache:', failures.map(result => result.status).join(', '));
    assert.deepEqual(failures.map(result => result.status), [403, 404, 404, 403, 403, 404, 404, 403]);
    assert.equal((await request('/api/cache-stats', beta)).status, 200);
    for (const route of ['/api/clients', '/api/data-quality', '/api/vendor-summary', '/api/analytics/trend', '/api/analytics/risk-by-client']) {
      assert.equal((await request(route, token)).body.length, 1);
    }
    assert.deepEqual((await request('/api/reconciliation/review?reconciliation_id=' + ids[0], token)).body,
      { status: 'open', note: '', updated_at: null });
    assert.equal((await request('/api/reconciliation/review', token, posted)).status, 200);
    const ready = await request('/api/ready', token);
    outage = true;
    const unavailable = await request('/api/ready', token);
    const health = await request('/api/health');
    outage = false;
    console.log('Readiness:', ready.status, JSON.stringify(ready.body), '| outage:', unavailable.status,
      JSON.stringify(unavailable.body), '| liveness:', health.status);
    assert.equal(ready.status, 200);
    assert.equal(ready.body.gemini.configured, true);
    assert.equal(ready.body.gemini.status, 'unchecked');
    const priorKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = '';
    try {
      const emptyReady = await request('/api/ready', token);
      assert.equal(emptyReady.body.gemini.configured, false);
      assert.equal(emptyReady.body.gemini.status, 'unconfigured');
    } finally {
      if (priorKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = priorKey;
    }
    assert.equal(unavailable.status, 503);
    assert.equal(health.status, 200);
    let throttled;
    for (let index = 0; index < 31; index++) throttled = await request('/api/clients');
    console.log('Rate limit:', throttled.status, throttled.body.code, 'Retry-After', throttled.retry);
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.retry) > 0);
  });
  await listen(createApp(), async request => {
    const review = await request('/api/reconciliation/review?reconciliation_id=' + ids[0], token);
    console.log('After app restart:', review.status, review.body.status, review.body.note);
    assert.equal(review.body.status, posted.status);
    assert.equal(review.body.note, posted.note);
  });
  assert.ok(query.mock.calls.every(({ arguments: [options] }) =>
    options.query.includes('client_gstin IN UNNEST(@authorized_clients)') && options.params.authorized_clients.length === 1));
});


test('G03 hosted review storage uses a scoped atomic key and fails closed when missing', async t => {
  process.env.VERCEL = '1';
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'firmA', [a]), user(beta, 'firmB', [b])]);
  process.env.DEMO_MODE = 'false';
  process.env.BIGQUERY_PROJECT_ID = 'fixture-project';
  process.env.BIGQUERY_CREDENTIALS = '{}';
  delete process.env.REVIEW_REDIS_REST_URL;
  delete process.env.REVIEW_REDIS_REST_TOKEN;
  t.mock.method(BigQuery.prototype, 'query', async ({ params }) => [
    rows.filter(row => params.authorized_clients.includes(row.client_gstin) && row.reconciliation_id === params.reconciliation_id),
  ]);
  const make = require('../../server/app').createApp;
  const endpoint = '/api/reconciliation/review';
  await listen(make(), async request => {
    assert.equal((await request(endpoint + '?reconciliation_id=' + ids[0], token)).status, 503);
  });
  process.env.REVIEW_REDIS_REST_URL = 'https://example.invalid/';
  process.env.REVIEW_REDIS_REST_TOKEN = 'fixture-redis-token';
  const actual = global.fetch;
  const values = new Map();
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1:')) return actual(url, options);
    assert.equal(String(url), 'https://example.invalid/');
    assert.equal(options.headers.Authorization, 'Bearer fixture-redis-token');
    const [verb, key, value] = JSON.parse(options.body);
    assert.match(key, /^decisionforge:review:[a-f0-9]{64}$/);
    if (verb === 'SET') values.set(key, value);
    return Response.json({ result: verb === 'SET' ? 'OK' : values.get(key) ?? null });
  });
  await listen(make(), async request => {
    for (const [i, key] of [token, beta].entries()) {
      const result = await request(endpoint, key, { reconciliation_id: ids[i], status: 'accepted', note: String(i) });
      assert.equal(result.status, 200);
    }
    assert.equal(values.size, 2);
    assert.equal((await request(endpoint + '?reconciliation_id=' + ids[0], beta)).status, 404);
  });
  await listen(make(), async request => {
    const result = await request(endpoint + '?reconciliation_id=' + ids[1], beta);
    assert.equal(result.body.note, '1');
    console.log('Hosted Redis fixture:', result.status, result.body.status, '| separate keys:', values.size);
  });
});

test('F-009 F-010 concurrent onboarding preserves distinct clients, prevents duplicates, sanitizes names, and stops hiding valid GSTINs with 0000/8888/9999', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-f009-f010-'));
  const validPanEdgeGstins = ['27ABCDE0000F1Z5', '29ABCDE8888G1Z3', '07ABCDE9999H1Z2', '09ABCDE1234K1Z8'];
  const prior = {
    ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
    DEMO_MODE: process.env.DEMO_MODE,
    VERCEL: process.env.VERCEL,
    BIGQUERY_PROJECT_ID: process.env.BIGQUERY_PROJECT_ID,
    DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
    DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
    DECISIONFORGE_IMPORT_DIR: process.env.DECISIONFORGE_IMPORT_DIR,
    DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR,
    DECISIONFORGE_REVIEW_DIR: process.env.DECISIONFORGE_REVIEW_DIR,
  };
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'firmRace', validPanEdgeGstins)]);
  process.env.DEMO_MODE = 'false';
  delete process.env.VERCEL;
  delete process.env.BIGQUERY_PROJECT_ID;
  process.env.DECISIONFORGE_TENANT = 'firmRace';
  process.env.DECISIONFORGE_DATA_DIR = dir;
  process.env.DECISIONFORGE_IMPORT_DIR = path.join(dir, 'imports');
  process.env.DECISIONFORGE_CASE_DIR = path.join(dir, 'cases');
  process.env.DECISIONFORGE_REVIEW_DIR = path.join(dir, 'reviews');
  t.after(async () => {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  const app = require('../../server/app').createApp({ dataDir: dir });
  try {
    await listen(app, async request => {
      // Concurrent distinct client writes + concurrent duplicate writes for the same GSTIN
      const [r0, r1, r2, r3a, r3b] = await Promise.all([
        request('/api/clients', token, { client_gstin: validPanEdgeGstins[0], client_name: '  Zero\n\tPan\rLtd  ' }),
        request('/api/clients', token, { client_gstin: validPanEdgeGstins[1], client_name: 'Eight Pan Corp' }),
        request('/api/clients', token, { client_gstin: validPanEdgeGstins[2], client_name: 'Nine Pan LLP' }),
        request('/api/clients', token, { client_gstin: validPanEdgeGstins[3], client_name: 'Race Winner' }),
        request('/api/clients', token, { client_gstin: validPanEdgeGstins[3], client_name: 'Race Duplicate' }),
      ]);
      assert.equal(r0.status, 200);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.deepEqual([r3a.status, r3b.status].sort((x, y) => x - y), [200, 409]);
      assert.equal(r0.body.client.client_name, 'Zero Pan Ltd');

      const listed = await request('/api/clients', token);
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.map(c => c.client_gstin).sort(), [...validPanEdgeGstins].sort());
    });
  } finally {
    app.locals.close?.();
  }
});
