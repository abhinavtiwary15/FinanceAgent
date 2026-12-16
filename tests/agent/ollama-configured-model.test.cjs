const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAiGateway } = require('../../server/ai/gateway');

test('readiness rejection remains a draft rejection with one classifier and no model dispatch', async t => {
  const saved = Object.fromEntries(['FINAGENT_OLLAMA_URL', 'FINAGENT_OLLAMA_MODEL'].map(key => [key, process.env[key]]));
  process.env.FINAGENT_OLLAMA_URL = 'http://127.0.0.1:11434'; // portability-fixture: Fetch is mocked in this test.
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const requests = [];
  let models = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const url = new URL(target);
    assert.equal(url.hostname, '127.0.0.1');
    requests.push([url.pathname, options.method, options.redirect, Boolean(options.body)]);
    return Response.json(url.pathname === '/api/tags' ? { models }
      : { message: { content: JSON.stringify({ text: '{{finding}}\n{{next_step}}' }) } });
  });
  const tenant = 'synthetic-firm';
  const ai = createAiGateway({ policyFor: () => ({ mode: 'local', allowed_cloud: false }),
    readKey: () => assert.fail('Local generation read the cloud key') });
  const record = { reconciliation_id: 'b'.repeat(64), mismatch_type: 'AMOUNT_MISMATCH',
    pr_total_itc_claimed: 1200, b_itc_available: 100, itc_at_risk: 100 };
  const tags = ['/api/tags', 'GET', 'error', false];
  const chat = ['/api/chat', 'POST', 'error', true];
  for (const fixture of [
    { model: 'fixture:CLOUD ', rows: [], reason: 'LOCAL_CLOUD_MODEL_DENIED', expected: [] },
    { model: 'fixture:local', rows: [{ name: 'fixture:local', remote_model: 'fixture-remote' }],
      reason: 'LOCAL_CLOUD_MODEL_DENIED', expected: [tags, tags] },
    { model: 'fixture', rows: [{ name: 'fixture:latest' }, { model: 'FIXTURE:latest', remote_host: 'synthetic' }],
      reason: 'LOCAL_CLOUD_MODEL_DENIED', expected: [tags, tags] },
    { model: 'fixture:local', rows: [{ name: 'other:local' }],
      reason: 'LOCAL_MODEL_NOT_FOUND', expected: [tags, tags] },
    { model: 'cloudsmith:local', rows: [{ name: 'cloudsmith:local' }], expected: [tags, tags, chat] },
  ]) {
    process.env.FINAGENT_OLLAMA_MODEL = fixture.model;
    models = fixture.rows;
    requests.length = 0;
    const ready = await ai.readiness(tenant, { probe: true });
    const draft = await ai.generate(record, 'vendor', 'en', tenant);
    assert.equal(ready.status, fixture.reason || 'reachable', fixture.model);
    assert.equal(draft.fallback_reason, fixture.reason, fixture.model);
    assert.equal(draft.source, fixture.reason ? 'template' : 'local-model', fixture.model);
    assert.deepEqual(requests, fixture.expected, fixture.model);
    console.log(fixture.model.trim() + ' | readiness=' + ready.status + ' | draft=' + draft.source + ' | requests=' +
      requests.map(item => item[0]).join(','));
  }
});
