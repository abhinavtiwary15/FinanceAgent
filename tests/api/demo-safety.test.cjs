const { token, user, authenticated, demoClients } = require('../access-fixtures.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const test = require('node:test');
const { BigQuery } = require('@google-cloud/bigquery');

const routes = [
  '/clients', '/reconciliation', '/data-quality', '/analytics/risk-by-client',
  '/analytics/trend', '/vendor-summary',
  '/reconciliation/detail?reconciliation_id=' + 'a'.repeat(64),
  '/communication/draft?reconciliation_id=' + 'a'.repeat(64) + '&draft_type=vendor',
];

async function withApp(entry, mode, run) {
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'local', demoClients)]);
  process.env.VERCEL = '1';
  process.env.DEMO_MODE = String(mode);
  process.env.BIGQUERY_PROJECT_ID = 'fixture-project';
  process.env.BIGQUERY_CREDENTIALS = '{}';
  delete require.cache[require.resolve(entry)];
  const app = require(entry);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run((path) => fetch('http://127.0.0.1:' + server.address().port + '/api' + path, authenticated()));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

for (const entry of ['../../server.js', '../../api/index.js']) {
  test(entry + ' returns typed 503s when BigQuery fails', async (t) => {
    t.mock.method(BigQuery.prototype, 'query', async () => { throw new Error('forced BigQuery outage'); });
    await withApp(entry, false, async request => {
      const results = await Promise.all(routes.map(async path => {
        const response = await request(path);
        const body = await response.json();
        return [path, response.status, body.code || 'no code'];
      }));
      console.log(JSON.stringify(results));
      for (const [path, status, code] of results) {
        assert.equal(status, 503, path);
        assert.equal(code, 'DATA_SOURCE_UNAVAILABLE', path);
      }
    });
  });

  test(entry + ' tags demo results without querying BigQuery', async (t) => {
    const query = t.mock.method(BigQuery.prototype, 'query', async () => { throw new Error('demo queried BigQuery'); });
    await withApp(entry, true, async request => {
      for (const path of ['/clients', '/reconciliation', '/data-quality', '/benchmark', '/health']) {
        const response = await request(path);
        const body = await response.json();
        console.log(path, response.status, body.source || 'no source');
        assert.equal(response.status, 200);
        assert.equal(body.source, 'demo');
      }
      assert.equal(query.mock.callCount(), 0);
    });
  });
}

for (const entry of ['../../server.js', '../../api/index.js']) {
  test(entry + ' serves only file-backed benchmarks and refuses missing CSV', async (t) => {
    const read = fs.readFileSync;
    let missing = false;
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (!String(file).endsWith('benchmark_results.csv')) return read(file, ...args);
      if (missing) throw new Error('fixture missing benchmark CSV');
      return 'Scale,Backend,Time (s)\n500,pandas,8\n500,cudf,2\n';
    });

    await withApp(entry, false, async request => {
      const available = await request('/benchmark');
      const rows = await available.json();
      assert.equal(available.status, 200);
      assert.deepEqual(rows.map(row => row['Time (s)']), [8, 2]);
      assert.ok(rows.every(row => row.provenance === 'unverified'));
      console.log('/benchmark', available.status, rows.map(row => row['Time (s)']), rows[0].provenance);
    });

    missing = true;
    await withApp(entry, false, async request => {
      const response = await request('/benchmark');
      const body = await response.json();
      console.log('/benchmark missing CSV', response.status, body.code);
      assert.equal(response.status, 503);
      assert.equal(body.code, 'BENCHMARK_UNAVAILABLE');
    });
  });
}
