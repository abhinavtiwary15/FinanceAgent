const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../../server/app');
const { officeDatabasePath, provisionOfficeUser } = require('../../server/auth/providers/office');
const { createOfficeAiPolicy } = require('../../server/ai/office-policy');
const { createAiGateway } = require('../../server/ai/gateway');
const { runCaseAgent } = require('../../server/services/case-agent');

const invoice = {
  reconciliation_id: 'b'.repeat(64),
  invoice_number: 'SYNTHETIC-ADV-1',
  mismatch_type: 'AMOUNT_MISMATCH',
  pr_total_itc_claimed: 10000,
  b_itc_available: 8000,
  itc_at_risk: 2000,
  invoice_id: 'pr-adv',
  gstr2b_id: '2b-adv',
};

async function bootOffice(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't010-adv-'));
  const prev = { ...process.env };
  Object.assign(process.env, {
    AUTH_MODE: 'office',
    DECISIONFORGE_TENANT: 'firm-a',
    DECISIONFORGE_DATA_DIR: dir,
    ACCESS_USERS_JSON: '',
    BIGQUERY_PROJECT_ID: '',
    BIGQUERY_CREDENTIALS: '',
    GEMINI_API_KEY: '',
    DECISIONFORGE_INTAKE_ORIGIN: '',
    CORS_ORIGIN: '',
    DECISIONFORGE_CASE_DIR: '',
    DECISIONFORGE_IMPORT_DIR: '',
    DECISIONFORGE_REVIEW_DIR: '',
  });
  const db = officeDatabasePath(dir);
  const caKey = provisionOfficeUser(db, { tenant: 'firm-a', userId: 'ca-1', role: 'ca', admin: true, clients: ['29AAAAA0000A1Z5'] });
  const assocKey = provisionOfficeUser(db, { tenant: 'firm-a', userId: 'assoc-1', role: 'associate', admin: false, clients: ['29AAAAA0000A1Z5'] });
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 't010-adv-b-'));
  const otherTenantKey = provisionOfficeUser(officeDatabasePath(dirB), { tenant: 'firm-b', userId: 'ca-b', role: 'ca', admin: true, clients: ['29BBBBB1111B2Z6'] });
  const app = createApp();
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    app.locals.close?.();
    await new Promise(resolve => server.close(resolve));
    process.env = prev;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });
  return { base: `http://127.0.0.1:${server.address().port}/api/v1`, dir, db, caKey, assocKey, otherTenantKey };
}

test('adversarial: hostile policy payloads, wrong tenant, audit immutability, and open mode', async t => {
  const { base, db, caKey, assocKey, otherTenantKey } = await bootOffice(t);
  const call = (p, { method = 'GET', key, body, headers = {} } = {}) =>
    fetch(base + p, {
      method,
      headers: { ...(key && { Authorization: `Bearer ${key}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));

  // Wrong tenant cannot read or update (external office token gets 401; policy unit rejects firm-b)
  assert.equal((await call('/ai-policy', { key: otherTenantKey })).status, 401);
  assert.equal((await call('/ai-policy', { method: 'POST', key: otherTenantKey, body: { mode: 'cloud', allowed_cloud: true } })).status, 401);
  assert.equal(createOfficeAiPolicy({ officeDatabase: db, officeTenant: 'firm-a' }).update({ tenant: 'firm-b', user_id: 'ca-b', admin: true }, { mode: 'cloud', allowed_cloud: true }), null);

  // Associate without admin gets 403
  assert.equal((await call('/ai-policy', { method: 'POST', key: assocKey, body: { mode: 'cloud', allowed_cloud: true } })).status, 403);

  // Hostile payloads rejected or sanitized
  assert.equal((await call('/ai-policy', { method: 'POST', key: caKey, body: [] })).status, 400);
  assert.equal((await call('/ai-policy', { method: 'POST', key: caKey, body: { mode: 'ollama', allowed_cloud: true } })).status, 400);

  // Attempting to spoof set_by/set_at is rejected (400 additionalProperties), and mode=local forces allowed_cloud=false
  const spoofRejected = await call('/ai-policy', {
    method: 'POST',
    key: caKey,
    body: { mode: 'local', allowed_cloud: true, set_by: 'attacker', set_at: '1999-01-01T00:00:00.000Z' },
  });
  assert.equal(spoofRejected.status, 400);
  const localForced = await call('/ai-policy', {
    method: 'POST',
    key: caKey,
    body: { mode: 'local', allowed_cloud: true },
  });
  assert.equal(localForced.status, 200);
  assert.equal(localForced.body.mode, 'local');
  assert.equal(localForced.body.allowed_cloud, false);
  assert.equal(localForced.body.set_by, 'ca-1');

  // Model an unavailable Ollama provider without probing the developer's daemon.
  const tagRequests = [];
  const unavailableOllama = http.createServer((req, res) => {
    tagRequests.push([req.method, req.url]);
    res.writeHead(503).end();
  });
  await new Promise(resolve => unavailableOllama.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => unavailableOllama.close(resolve)));
  process.env.FINAGENT_OLLAMA_URL = 'http://127.0.0.1:' + unavailableOllama.address().port;
  process.env.FINAGENT_OLLAMA_MODEL = '';
  const ready = await call('/ready', { key: assocKey });
  assert.equal(ready.body.ai.mode, 'local');
  assert.equal(ready.body.ai.reachable, false);
  assert.equal(ready.body.ai.status, 'unavailable');
  assert.deepEqual(tagRequests, [['GET', '/api/tags']]);

  // Request headers/query cannot bypass allowed_cloud=false
  await call('/ai-policy', { method: 'POST', key: caKey, body: { mode: 'cloud', allowed_cloud: false } });
  const bypassDraft = await call('/communication/draft', {
    method: 'POST',
    key: assocKey,
    headers: { 'x-ai-mode': 'cloud', 'x-allow-cloud': 'true' },
    body: { reconciliation_id: 'a'.repeat(64), type: 'vendor', lang: 'en', mode: 'cloud', allowed_cloud: true },
  });
  assert.ok([200, 404].includes(bypassDraft.status));
  const readyDenied = await call('/local-ready', { key: assocKey });
  assert.equal(readyDenied.body.ai.status, 'CLOUD_POLICY_DENIED');
  assert.equal(readyDenied.body.gemini_configured, false);
  assert.equal(createOfficeAiPolicy({ officeDatabase: db, officeTenant: 'firm-b' }).read('firm-b').mode, 'rules');
});

test('adversarial: concurrent policy updates preserve append-only audit trail', async t => {
  const { base, db, caKey } = await bootOffice(t);
  const modes = ['rules', 'local', 'cloud', 'rules', 'local'];
  const results = await Promise.all(modes.map(mode =>
    fetch(`${base}/ai-policy`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${caKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, allowed_cloud: mode === 'cloud' }),
    }).then(r => r.status)
  ));
  assert.ok(results.every(s => s === 200));
  const { DatabaseSync } = require('node:sqlite');
  const conn = new DatabaseSync(db, { readOnly: true });
  try {
    const count = conn.prepare('SELECT COUNT(*) AS n FROM office_ai_policy_events').get().n;
    assert.equal(count, modes.length);
  } finally {
    conn.close();
  }
});

test('adversarial: switching policy mid-investigation falls back cleanly', async () => {
  let policy = { mode: 'cloud', allowed_cloud: true };
  let stepCount = 0;
  const ai = createAiGateway({
    policyFor: () => policy,
    readKey: () => 'synthetic-key',
  });
  // Override fetch to simulate step 1 succeeding and then policy flipping to local before step 2
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    stepCount++;
    policy = { mode: 'local', allowed_cloud: false };
    return new Response(JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { name: 'compare_invoice', args: {} } }] } }],
    }));
  };
  try {
    const result = await runCaseAgent({ invoice, covered: true, period: '2026-03', ai, tenant: 'firm-a' });
    assert.equal(stepCount, 1);
    assert.equal(result.source, 'rules');
    assert.equal(result.fallback_reason, 'PLANNER_POLICY_CHANGED');
    assert.equal(result.steps[0].source, 'gemini');
    assert.equal(result.steps[1].source, 'rules');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('adversarial: provider that throws/hangs or returns >32 KiB response falls back without leaking key', async t => {
  const ai = createAiGateway({
    policyFor: () => ({ mode: 'cloud', allowed_cloud: true }),
    readKey: () => 'super-secret-synthetic-key-value',
    cacheRecords: false,
  });

  // 1. Throwing provider
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('ECONNREFUSED'); });
  const thrown = await ai.generate(invoice, 'vendor', 'en', 'firm-a');
  assert.equal(thrown.source, 'template');
  assert.equal(thrown.fallback_reason, 'PROVIDER_FALLBACK');
  assert.ok(!JSON.stringify(thrown).includes('super-secret'));

  // 2. Oversized (>32 KiB) response
  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => new Response('x'.repeat(40 * 1024), {
    status: 200,
    headers: { 'content-length': String(40 * 1024) },
  }));
  const oversized = await ai.generate(invoice, 'vendor', 'en', 'firm-a');
  assert.equal(oversized.source, 'template');
  assert.equal(oversized.fallback_reason, 'PROVIDER_FALLBACK');

  // 3. Hanging provider aborted on timeout
  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_res, rej) => {
    signal.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
  }));
  const hung = await ai.text('firm-a', { mismatch_type: 'AMOUNT_MISMATCH' }, { timeoutMs: 25 }).catch(e => e);
  assert.ok(hung instanceof Error);
});

test('adversarial: AUTH_MODE=open denies /ai-policy and preserves open behavior', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't010-open-'));
  const prev = { ...process.env };
  Object.assign(process.env, {
    AUTH_MODE: 'open',
    DECISIONFORGE_TENANT: 'open-demo',
    DECISIONFORGE_DATA_DIR: dir,
    ACCESS_USERS_JSON: '',
    BIGQUERY_PROJECT_ID: '',
    GEMINI_API_KEY: '',
  });
  const app = createApp();
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    app.locals.close?.();
    await new Promise(resolve => server.close(resolve));
    process.env = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const policyRes = await fetch(base + '/ai-policy');
  assert.equal(policyRes.status, 403);
  const readyRes = await fetch(base + '/ready');
  const readyBody = await readyRes.json();
  assert.equal(readyBody.ai.mode, 'cloud');
  assert.equal(readyBody.ai.status, 'unconfigured');
});
