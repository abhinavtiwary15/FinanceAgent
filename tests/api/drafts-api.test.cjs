const { token, user, authenticated, demoClients } = require('../access-fixtures.cjs');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const { BigQuery } = require('@google-cloud/bigquery');

test('D02 draft lookup verifies changed and deleted records before consulting cache', async t => {
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'local', [demoClients[0]])]);
  process.env.VERCEL = '1';
  process.env.DEMO_MODE = 'false';
  process.env.BIGQUERY_PROJECT_ID = 'fixture-project';
  process.env.BIGQUERY_CREDENTIALS = '{}';
  process.env.GEMINI_API_KEY = 'api-fixture-key';
  const id = 'b'.repeat(64);
  let row = {
    reconciliation_id: id, client_gstin: demoClients[0], invoice_number: 'CACHE-01', vendor_name: 'Vendor Ltd',
    mismatch_type: 'AMOUNT_MISMATCH', pr_total_itc_claimed: '120000', b_itc_available: '10000', itc_at_risk: '4500',
  };
  const db = t.mock.method(BigQuery.prototype, 'query', async () => [row ? [row] : []]);
  let providerCalls = 0;
  const fetchLocal = global.fetch;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1:')) return fetchLocal(url, options);
    assert.equal(new URL(url).hostname, 'generativelanguage.googleapis.com');
    providerCalls++;
    return new Response(JSON.stringify({ candidates: [{
      finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ text: '{{finding}}\n{{next_step}}' }) }] },
    }] }));
  });
  // This regression exercises cloud draft caching on the Vercel entry.
  // The fixture selects cloud explicitly so the production default can stay rules.
  const gateway = require('../../server/ai/gateway');
  t.mock.method(gateway, 'createWorkspaceAi', () => gateway.createAiGateway({
    policyFor: () => ({ mode: 'cloud', allowed_cloud: true }),
  }));
  const app = require('../../api/index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  try {
    const url = base + '/communication/draft?reconciliation_id=' + id + '&draft_type=client';
    const response = await fetch(url, authenticated());
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const first = await response.json();
    assert.equal(first.source, 'gemini');
    assert.match(first.draft, /₹1,10,000\.00/);
    assert.deepEqual(await (await fetch(url, authenticated())).json(), first);
    assert.equal(providerCalls, 1);
    assert.equal(db.mock.callCount(), 2);

    row = { ...row, pr_total_itc_claimed: '125000' };
    const changed = await (await fetch(url, authenticated())).json();
    const detail = await (await fetch(base + '/reconciliation/detail?reconciliation_id=' + id, authenticated())).json();
    assert.match(changed.draft, /₹1,15,000\.00/);
    assert.equal(changed.provenance.source, 'gemini');
    assert.equal(detail.explanation_source, 'template');
    assert.match(detail.explanation, /₹1,15,000\.00/);
    row = null;
    const deleted = await fetch(url, authenticated());
    assert.equal(deleted.status, 404);
    assert.equal(providerCalls, 2);
    assert.equal(db.mock.callCount(), 5);
    console.log('Draft after change: gemini ₹1,15,000.00 | after deletion:', deleted.status,
      '| provider calls:', providerCalls, '| fresh row lookups:', db.mock.callCount());
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
