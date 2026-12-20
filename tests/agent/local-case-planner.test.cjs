const assert = require('node:assert/strict');
const http = require('node:http');
const dns = require('node:dns');
const net = require('node:net');
const https = require('node:https');
const { once } = require('node:events');
const { test } = require('node:test');
const { createAiGateway } = require('../../server/ai/gateway');
const { runCaseAgent } = require('../../server/services/case-agent');

const model = 'synthetic-planner:latest';
const facts = {
  invoice: { mismatch_type: 'MISSING_IN_2B', invoice_id: 'synthetic-pr', itc_at_risk: 450 },
  covered: true,
  period: '2026-03',
  caseSummary: { evidence_version: 1 },
  vendorHistory: { total_invoices: 1, mismatches: 1 },
  tenant: 'synthetic-firm',
};
const call = (name, args = {}) => ({ function: { name, arguments: args } });
const good = [call('inspect_statement'), call('compare_invoice'), call('get_case_summary'),
  call('get_vendor_history'), call('propose_next_action', { action: 'prepare_outreach' })];

async function fake(t, reply, { entry = { name: model }, budgets, policyFor } = {}) {
  const seen = [];
  let chatCount = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    seen.push({ method: req.method, path: req.url, body, peer: req.socket.remoteAddress });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [entry] }));
    const output = reply(chatCount++);
    if (output === null) return; // connection remains open until the bounded gateway request aborts
    if (output === 'redirect') {
      res.writeHead(302, { location: 'http://synthetic.invalid/' });
      return res.end();
    }
    return res.end(JSON.stringify({ message: { role: 'assistant', tool_calls: output } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const settings = {
    FINAGENT_OLLAMA_URL: origin, FINAGENT_OLLAMA_MODEL: model,
    FINAGENT_OLLAMA_PLAN_STEP_MS: budgets?.step,
    FINAGENT_OLLAMA_PLAN_TOTAL_MS: budgets?.total,
  };
  const saved = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  });
  const ai = createAiGateway({
    policyFor: policyFor ?? (() => ({ mode: 'local', allowed_cloud: false })),
    readKey: () => assert.fail('Local planning must not read cloud credentials'),
  });
  return { run: () => runCaseAgent({ ...facts, ai }), seen, origin };
}

test('local planner completes five steps and sends native Ollama tool turns over loopback', async t => {
  const f = await fake(t, index => [good[index]]);
  const fetchReal = globalThis.fetch;
  const attempts = [];
  const deny = label => { attempts.push(label); throw new Error('Unexpected outbound connection'); };
  for (const target of [dns, dns.promises]) {
    for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6', 'reverse']) {
      t.mock.method(target, method, () => deny(method));
    }
  }
  for (const target of [http, https]) {
    for (const method of ['request', 'get']) t.mock.method(target, method, () => deny(method));
  }
  const connect = net.Socket.prototype.connect;
  t.mock.method(net.Socket.prototype, 'connect', function (...args) {
    const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (opts?.host !== '127.0.0.1' || String(opts.port) !== new URL(f.origin).port) deny('net');
    return connect.apply(this, args);
  });
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (new URL(url).origin !== f.origin || options.redirect !== 'error') deny('fetch');
    return fetchReal(url, options);
  });
  const result = await f.run();
  assert.equal(result.source, 'local-model');
  assert.equal(result.planner_provenance_version, 1);
  assert.deepEqual(result.steps.map(step => step.source), Array(5).fill('local-model'));
  const chats = f.seen.filter(req => req.path === '/api/chat');
  assert.equal(chats.length, 5);
  assert.deepEqual(chats[1].body.messages.slice(-2), [
    { role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { index: 0, ...good[0].function } }] },
    { role: 'tool', tool_name: 'inspect_statement', content: JSON.stringify({ covered: true, period: '2026-03' }) },
  ]);
  assert.equal(chats[4].body.tools.find(tool => tool.function.name === 'propose_next_action').function.parameters.type, 'object');
  assert.ok(f.seen.every(req => req.peer === '127.0.0.1'));
  assert.deepEqual(attempts, []);
});

test('a mid-loop failure leaves model then rules sources in order', async t => {
  const f = await fake(t, index => index === 0 ? [good[0]] : []);
  const result = await f.run();
  assert.equal(result.source, 'mixed');
  assert.equal(result.planner_provenance_version, 1);
  assert.deepEqual(result.steps.map(step => step.source), ['local-model', 'rules', 'rules']);
  assert.equal(result.fallback_reason, 'PROVIDER_FALLBACK');
  assert.equal(f.seen.filter(req => req.path === '/api/chat').length, 2);
});

for (const [name, reply] of [
  ['mutation', [call('send_email')]],
  ['unknown', [call('unrecognized')]],
  ['prototype', [call('inspect_statement', '{"__proto__":{"polluted":true}}')]],
  ['malformed', [call('inspect_statement', '{broken')]],
  ['multi-tool', [good[0], good[1]]],
  ['redirect', 'redirect'],
]) {
  test('local planner rejects ' + name + ' and sticks to rules', async t => {
    const f = await fake(t, () => reply);
    const result = await f.run();
    assert.equal(result.source, 'rules');
    assert.ok(result.steps.every(step => step.source === 'rules'));
    assert.equal(f.seen.filter(req => req.path === '/api/chat').length, 1);
  });
}

test('an exhausted shared deadline falls back without another Ollama call', async t => {
  const f = await fake(t, index => index === 0 ? [good[0]] : null, { budgets: { step: 2500, total: 1500 } });
  const result = await f.run();
  assert.equal(result.source, 'mixed');
  assert.equal(result.steps[0].source, 'local-model');
  assert.ok(result.steps.slice(1).every(step => step.source === 'rules'));
  assert.equal(f.seen.filter(req => req.path === '/api/chat').length, 2);
});

test('shared configured-model policy blocks dispatch of a remote model', async t => {
  const f = await fake(t, () => [good[0]], { entry: { name: model, remote_model: 'synthetic-remote' } });
  const result = await f.run();
  assert.equal(result.source, 'rules');
  assert.equal(result.fallback_reason, 'LOCAL_CLOUD_MODEL_DENIED');
  assert.deepEqual(f.seen.map(req => req.path), ['/api/tags']);
});

test('policy changes cannot move an in-flight local investigation to cloud', async t => {
  let policy = { mode: 'local', allowed_cloud: false };
  const f = await fake(t, () => {
    policy = { mode: 'cloud', allowed_cloud: true };
    return [good[0]];
  }, { policyFor: () => policy });
  const result = await f.run();
  assert.equal(result.source, 'mixed');
  assert.equal(result.fallback_reason, 'LOCAL_POLICY_CHANGED');
  assert.equal(result.steps[0].fallback_reason, undefined);
  assert.equal(result.steps[1].fallback_reason, 'LOCAL_POLICY_CHANGED');
  assert.equal(result.steps[2].fallback_reason, undefined);
  assert.equal(f.seen.filter(req => req.path === '/api/chat').length, 1);
});

test('Step 1 provider failure records fallback_reason only on step 1, and rules mode records none', async t => {
  const f = await fake(t, () => [], { policyFor: () => ({ mode: 'local', allowed_cloud: false }) });
  const localFail = await f.run();
  assert.equal(localFail.steps[0].fallback_reason, 'PROVIDER_FALLBACK');
  assert.equal(localFail.steps[1].fallback_reason, undefined);

  const r = await fake(t, () => [], { policyFor: () => ({ mode: 'rules', allowed_cloud: false }) });
  const rulesOnly = await r.run();
  assert.equal(rulesOnly.fallback_reason, undefined);
  assert.ok(rulesOnly.steps.every(s => s.fallback_reason === undefined));
});

test('terminal-action provider failure records fallback_reason on the terminal step', async t => {
  const f = await fake(t, index => index < 2 ? [good[index]] : []);
  const result = await f.run();
  assert.equal(result.source, 'mixed');
  assert.equal(result.fallback_reason, 'PROVIDER_FALLBACK');
  assert.deepEqual(result.steps.map(s => s.source), ['local-model', 'local-model', 'rules']);
  assert.equal(result.steps[0].fallback_reason, undefined);
  assert.equal(result.steps[1].fallback_reason, undefined);
  assert.equal(result.steps[2].fallback_reason, 'PROVIDER_FALLBACK');
});

test('mixed planner sources persist in office case events, signed JSON, and PDF', async t => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { createApp } = require('../../server/app');
  const { officeDatabasePath, provisionOfficeUser } = require('../../server/auth/providers/office');
  const { openImportStore } = require('../../server/stores/import-store');
  const { createOfficeAiPolicy } = require('../../server/ai/office-policy');
  const { verifySignedClosePack, closePackSections, createClosePackPdf } =
    await import('../../src/features/close/close-pack-pdf.mjs');
  const PDFDocument = require('pdfkit');

  await fake(t, index => index === 0 ? [good[0]] : []);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'local-planner-pack-'));
  const tenant = facts.tenant;
  const client = '29AAAAA0000A1Z5';
  const caseId = 'd'.repeat(64);
  const role = { tenant, userId: 'synthetic-ca', role: 'ca', admin: true, clients: [client] };
  const db = officeDatabasePath(dir);
  const credential = provisionOfficeUser(db, role);
  const policy = createOfficeAiPolicy({ officeDatabase: db, officeTenant: tenant });
  policy.update({ tenant, user_id: role.userId, case_role: role.role }, { mode: 'local', allowed_cloud: false });
  const config = {
    AUTH_MODE: 'office', DEMO_MODE: 'false', VERCEL: '', DECISIONFORGE_TENANT: tenant,
    DECISIONFORGE_DATA_DIR: dir,
  };
  const oldEnv = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  Object.assign(process.env, config);

  let server;
  let app;
  t.after(async () => {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    app?.locals.close();
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });
  const store = openImportStore(path.join(dir, 'local-imports'), tenant);
  try {
    for (const kind of ['pr', 'gstr2b']) {
      const staged = store.stage(client, kind, {}, 'synthetic-' + kind);
      store.commit(client, staged.id, [], { filing_period: facts.period }, false);
    }
    const job = store.claim();
    store.finish(job.id, job.lease, { rows: [{
      ...facts.invoice, reconciliation_id: caseId, client_gstin: client, filing_period: facts.period,
      vendor_gstin: '27BBBBB1111B1Z4', vendor_name: 'Vendor A', invoice_number: 'SYNTHETIC',
      risk_label: 'HIGH', pr_invoice_date: '2026-03-01',
    }], summary: { clean_matches: 0, mismatches: 1, data_quality: 0, itc_at_risk_cents: 45000 } }, null);
  } finally {
    store.close();
  }

  app = createApp({ skipAutoSeed: true });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const request = async (route, expected, body) => {
    const response = await fetch(base + route, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + credential, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, expected, route + ': ' + (result.error ?? ''));
    return result;
  };
  const opened = await request('/cases', 201, { reconciliation_id: caseId });
  const reviewed = await request('/cases/' + opened.id + '/investigate', 200, {});
  const { investigation, timeline } = reviewed;
  const sources = ['local-model', 'rules', 'rules'];
  assert.equal(investigation.source, 'mixed');
  assert.equal(investigation.planner_provenance_version, 1);
  assert.deepEqual(investigation.steps.map(step => step.source), sources);
  assert.deepEqual(investigation.steps.map(step => step.fallback_reason), [undefined, 'PROVIDER_FALLBACK', undefined]);
  const caseEvent = timeline.events.find(event => event.kind === 'investigation_recorded');
  assert.equal(caseEvent.details.source, 'mixed');
  assert.equal(caseEvent.details.planner_provenance_version, 1);
  assert.deepEqual(caseEvent.details.steps.map(step => step.source), sources);
  assert.deepEqual(caseEvent.details.steps.map(step => step.fallback_reason), [undefined, 'PROVIDER_FALLBACK', undefined]);

  const period = (await request('/close-periods', 200)).data.find(item => item.filing_period === facts.period);
  const packRoute = '/close-periods/' + period.id + '/pack';
  const preview = await request(packRoute, 200);
  await request(packRoute + '/sign', 201, { digest: preview.digest, disposition: 'Carry this synthetic case forward.' });
  const signed = await request(packRoute + '/1', 200);
  await verifySignedClosePack(signed);
  const packEvent = signed.payload.cases[0].events.find(event => event.kind === 'investigation_recorded');
  assert.deepEqual(packEvent.details, caseEvent.details);
  const lines = new Map(closePackSections(signed.payload)).get('Case decisions and correspondence').flat();
  assert.ok(lines.some(line => /Step 1 .*local-model/.test(line)));
  assert.ok(lines.some(line => /Step 2 .*rules \(provider fallback\)/.test(line)));

  // Legacy records without fallback_reason must render unchanged
  const legacyPayload = structuredClone(signed.payload);
  delete legacyPayload.cases[0].events.find(e => e.kind === 'investigation_recorded').details.steps[1].fallback_reason;
  const legacyLines = new Map(closePackSections(legacyPayload)).get('Case decisions and correspondence').flat();
  const legacyStep2 = legacyLines.find(line => /Step 2 .*rules/.test(line));
  assert.ok(legacyStep2 && !legacyStep2.includes('provider fallback'));

  await t.test('The PDF retains the planner provenance', async () => {
    const pdfLines = [];
    class InspectablePdf extends PDFDocument {
      text(value, ...args) {
        pdfLines.push(String(value));
        return super.text(value, ...args);
      }
    }
    const pdf = createClosePackPdf(InspectablePdf, await fs.readFile('public/fonts/NotoSansDevanagari.ttf'), signed);
    const finished = once(pdf, 'end');
    pdf.resume();
    pdf.end();
    await finished;
    assert.ok(pdfLines.some(line => /Step 1 .*local-model/.test(line)));
    assert.ok(pdfLines.some(line => /Step 2 .*rules \(provider fallback\)/.test(line)));
  });
  console.log('Office response, persisted case event, and signed JSON digest agree on ' + sources.join(', '));
});
