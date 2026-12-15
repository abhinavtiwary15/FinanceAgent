const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { createAiGateway } = require('../../server/ai/gateway');
const { runCaseAgent } = require('../../server/services/case-agent');

const MODEL = 'review-synthetic:latest';
const BASE_FACTS = {
  invoice: { mismatch_type: 'CLEAN_MATCH', invoice_id: 'pr-1', gstr2b_id: 'g2b-1', itc_at_risk: 0 },
  covered: true,
  period: '2026-03',
  caseSummary: { evidence_version: 1 },
  vendorHistory: { total_invoices: 1, clean_matches: 1, mismatches: 0 },
  priorPeriodStatus: { prior_cases: 0, open_in_prior_period: false },
  outreach: { messages: [] },
  tenant: 'review-firm',
};

async function withFakeOllama(t, handler, { policyFor } = {}) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    seen.push({ method: req.method, url: req.url, body });
    if (req.url === '/api/tags') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ models: [{ name: MODEL }] }));
    }
    return handler(req, res, seen.filter(r => r.url === '/api/chat').length - 1, body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const savedUrl = process.env.FINAGENT_OLLAMA_URL;
  const savedModel = process.env.FINAGENT_OLLAMA_MODEL;
  process.env.FINAGENT_OLLAMA_URL = origin;
  process.env.FINAGENT_OLLAMA_MODEL = MODEL;
  t.after(async () => {
    if (savedUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL;
    else process.env.FINAGENT_OLLAMA_URL = savedUrl;
    if (savedModel === undefined) delete process.env.FINAGENT_OLLAMA_MODEL;
    else process.env.FINAGENT_OLLAMA_MODEL = savedModel;
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  });
  const ai = createAiGateway({
    policyFor: policyFor ?? (() => ({ mode: 'local', allowed_cloud: false })),
    readKey: () => assert.fail('Local mode must never read cloud Gemini key'),
  });
  return { ai, seen, origin };
}

for (const [label, toolCalls] of [
  ['unknown tool delete_case', [{ function: { name: 'delete_case', arguments: {} } }]],
  ['non-empty arguments on read-only tool', [{ function: { name: 'inspect_statement', arguments: { extra: 1 } } }]],
  ['constructor pollution key in arguments', [{ function: { name: 'inspect_statement', arguments: '{"constructor":{"prototype":{"pwn":true}}}' } }]],
  ['zero-tool reply with text', []],
  ['disallowed propose_next_action value sign_off', [{ function: { name: 'propose_next_action', arguments: { action: 'sign_off' } } }]],
  ['mutation tool name close_period', [{ function: { name: 'close_period', arguments: {} } }]],
  ['mutation tool name update_policy', [{ function: { name: 'update_policy', arguments: {} } }]],
]) {
  test('adversarial local planner rejects ' + label + ' and falls back to rules', async t => {
    const { ai, seen } = await withFakeOllama(t, (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ message: { role: 'assistant', content: 'text', tool_calls: toolCalls } }));
    });
    const result = await runCaseAgent({ ...BASE_FACTS, ai });
    assert.equal(result.source, 'rules');
    assert.ok(result.steps.every(step => step.source === 'rules'));
    assert.equal(seen.filter(r => r.url === '/api/chat').length, 1);
  });
}

test('adversarial local planner rejects oversized (>1MB) Ollama reply and falls back to rules', async t => {
  const { ai, seen } = await withFakeOllama(t, (_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      message: { role: 'assistant', content: 'x'.repeat(1_200_000), tool_calls: [{ function: { name: 'inspect_statement', arguments: {} } }] },
    }));
  });
  const result = await runCaseAgent({ ...BASE_FACTS, ai });
  assert.equal(result.source, 'rules');
  assert.ok(result.steps.every(step => step.source === 'rules'));
  assert.equal(seen.filter(r => r.url === '/api/chat').length, 1);
});

test('adversarial local planner enforces 5-step cap even when 6 read-only tools are available', async t => {
  const toolOrder = ['inspect_statement', 'compare_invoice', 'inspect_outreach', 'get_case_summary', 'get_vendor_history', 'get_prior_period_status'];
  const { ai, seen } = await withFakeOllama(t, (_req, res, _stepIdx, body) => {
    const offered = body.tools.map(x => x.function.name);
    const name = toolOrder.find(n => offered.includes(n)) || 'propose_next_action';
    const args = name === 'propose_next_action' ? { action: 'request_ca_review' } : {};
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: { role: 'assistant', tool_calls: [{ function: { name, arguments: args } }] } }));
  });
  const result = await runCaseAgent({ ...BASE_FACTS, ai });
  assert.equal(result.steps.length, 5);
  assert.equal(result.source, 'local-model');
  assert.equal(result.action, 'request_ca_review');
  assert.equal(seen.filter(r => r.url === '/api/chat').length, 5);
});

test('adversarial local planner never calls cloud after cloud consent was given and then revoked to local', async t => {
  let policy = { mode: 'cloud', allowed_cloud: true };
  const toolOrder = ['inspect_statement', 'compare_invoice', 'inspect_outreach', 'propose_next_action'];
  const { ai } = await withFakeOllama(t, (_req, res, stepIdx, body) => {
    const offered = body.tools.map(x => x.function.name);
    const name = toolOrder.find(n => offered.includes(n)) || 'propose_next_action';
    const args = name === 'propose_next_action' ? { action: 'request_ca_review' } : {};
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: { role: 'assistant', tool_calls: [{ function: { name, arguments: args } }] } }));
  }, { policyFor: () => policy });
  // Switch from consented cloud to local before running
  policy = { mode: 'local', allowed_cloud: false };
  const result = await runCaseAgent({ ...BASE_FACTS, ai });
  assert.equal(result.source, 'local-model');
  assert.equal(result.action, 'request_ca_review');
});
