const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dns = require('node:dns');
const net = require('node:net');

const { createAiGateway } = require('../../server/ai/gateway');
const { runCaseAgent } = require('../../server/services/case-agent');
const local = require('../../server/ai/providers/local');
const { resolveOllamaOrigin, detectHardware } = require('../../server/ai/providers/ollama-client');

const invoice = {
  reconciliation_id: 'c'.repeat(64),
  invoice_number: 'SYNTHETIC-OLLAMA-1',
  mismatch_type: 'AMOUNT_MISMATCH',
  pr_total_itc_claimed: 120000,
  b_itc_available: 10000,
  itc_at_risk: 4500,
  invoice_id: 'pr-ollama',
  gstr2b_id: '2b-ollama',
};

async function startFakeOllama(t, handler) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    await handler(req, res, body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('resolveOllamaOrigin enforces loopback unless explicitly allow-listed', () => {
  assert.equal(resolveOllamaOrigin('http://127.0.0.1:11434'), 'http://127.0.0.1:11434'); // portability-fixture: Pure URL parser inputs.
  assert.equal(resolveOllamaOrigin('http://localhost:11434'), 'http://localhost:11434'); // portability-fixture: Pure URL parser inputs.
  assert.throws(() => resolveOllamaOrigin('http://192.168.1.50:11434', ''), { message: 'non_loopback_ollama_denied' }); // portability-fixture: Pure URL parser inputs.
  assert.equal(
    resolveOllamaOrigin('http://192.168.1.50:11434', 'http://192.168.1.50:11434'), // portability-fixture: Pure URL parser inputs.
    'http://192.168.1.50:11434' // portability-fixture: Pure URL parser inputs.
  );
  assert.throws(() => resolveOllamaOrigin('ftp://127.0.0.1:11434'), { message: 'invalid_ollama_url' }); // portability-fixture: Pure URL parser inputs.
});

test('hardwareCheck reports RAM, CPU cores, free disk, and CPU-only default', () => {
  const prevGpu = process.env.FINAGENT_OLLAMA_GPU;
  delete process.env.FINAGENT_OLLAMA_GPU;
  try {
    const hw = detectHardware(process.cwd());
    assert.ok(hw.ram_gb > 0);
    assert.ok(hw.cpu_cores >= 1);
    assert.ok(hw.free_disk_gb === null || hw.free_disk_gb >= 0);
    assert.equal(hw.cpu_only_default, true);
    assert.ok(Array.isArray(hw.recommended_tiers) && hw.recommended_tiers.length >= 2);
  } finally {
    if (prevGpu !== undefined) process.env.FINAGENT_OLLAMA_GPU = prevGpu;
  }
});

test('local mode contacts only loopback fake Ollama server, uses CPU-only default, and labels local-model', async t => {
  const seenRequests = [];
  const baseUrl = await startFakeOllama(t, (req, res, body) => {
    seenRequests.push({ url: req.url, body });
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ models: [{ name: 'synthetic-qwen:3b-q4' }] }));
    }
    if (req.url === '/api/chat') {
      assert.equal(body.options.num_gpu, 0);
      assert.equal(body.stream, false);
      const userText = body.messages.at(-1)?.content || '';
      if (userText.includes('Reply with a single word OK')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ message: { role: 'assistant', content: 'OK' } }));
      }
      if (body.format) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          message: { role: 'assistant', content: JSON.stringify({ text: '{{finding}}\n{{next_step}}' }) },
        }));
      }
      const allowed = body.tools.map(tool => tool.function.name);
      const chosen = ['compare_invoice', 'inspect_statement', 'propose_next_action'].find(name => allowed.includes(name));
      const args = chosen === 'propose_next_action' ? { action: 'prepare_outreach' } : {};
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        message: { role: 'assistant', tool_calls: [{ function: { name: chosen, arguments: args } }] },
      }));
    }
    res.writeHead(404);
    return res.end();
  });

  // Deny any non-loopback network call (T-010 style)
  const externalCalls = [];
  const denyExternal = () => { externalCalls.push('external'); throw new Error('External network denied'); };
  for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6', 'reverse']) {
    t.mock.method(dns, method, denyExternal);
    t.mock.method(dns.promises, method, denyExternal);
  }
  const origFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, opts) => {
    const parsed = new URL(String(url));
    if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) {
      externalCalls.push(parsed.hostname);
      throw new Error('Non-loopback fetch denied');
    }
    return origFetch(url, opts);
  });

  const prevUrl = process.env.FINAGENT_OLLAMA_URL;
  const prevModel = process.env.FINAGENT_OLLAMA_MODEL;
  process.env.FINAGENT_OLLAMA_URL = baseUrl;
  process.env.FINAGENT_OLLAMA_MODEL = 'synthetic-qwen:3b-q4';
  t.after(() => {
    if (prevUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL; else process.env.FINAGENT_OLLAMA_URL = prevUrl;
    if (prevModel === undefined) delete process.env.FINAGENT_OLLAMA_MODEL; else process.env.FINAGENT_OLLAMA_MODEL = prevModel;
  });

  const models = await local.list();
  assert.deepEqual(models, ['synthetic-qwen:3b-q4']);

  const testResult = await local.testModel();
  assert.deepEqual(testResult, { ok: true, model: 'synthetic-qwen:3b-q4', source: 'local-model', reply: 'OK' });

  const draft = await local.text(
    { placeholders: { finding: '{{finding}}', next_step: '{{next_step}}' } },
    { validateSlots: { finding: 'Amount mismatch', next_step: 'Contact supplier' }, validateOptions: { lang: 'en', required: ['finding', 'next_step'] } }
  );
  assert.equal(draft.text, '{{finding}}\n{{next_step}}');

  const requestsBeforeAgent = seenRequests.length;
  const ai = createAiGateway({ policyFor: () => ({ mode: 'local', allowed_cloud: false }) });
  const agentResult = await runCaseAgent({ invoice, covered: true, period: '2026-03', ai, tenant: 'firm-a' });
  assert.equal(agentResult.source, 'local-model');
  assert.equal(agentResult.fallback_reason, undefined);
  assert.equal(agentResult.action, 'prepare_outreach');
  assert.ok(agentResult.steps.every(s => s.source === 'local-model'));
  assert.deepEqual(externalCalls, []);
  assert.deepEqual(seenRequests.slice(requestsBeforeAgent).map(req => req.url),
    ['/api/tags', '/api/chat', '/api/tags', '/api/chat', '/api/tags', '/api/chat']);
});

test('local mode rejects number invention and falls back on malformed tool call, timeout, connection refused, and oversized response', async t => {
  let behavior = 'malformed';
  const baseUrl = await startFakeOllama(t, async (req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'synthetic-qwen:3b-q4' }] }));
    if (behavior === 'malformed') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ message: { role: 'assistant', tool_calls: [] } }));
    }
    if (behavior === 'invent-number') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        message: { role: 'assistant', content: JSON.stringify({ text: 'The difference is ₹500.' }) },
      }));
    }
    if (behavior === 'oversized') {
      const big = 'x'.repeat(40 * 1024);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(big.length) });
      return res.end(big);
    }
    if (behavior === 'timeout') {
      await new Promise(r => setTimeout(r, 200));
      if (!res.writableEnded) { res.writeHead(200); res.end('{}'); }
      return;
    }
  });

  const prevUrl = process.env.FINAGENT_OLLAMA_URL;
  const prevModel = process.env.FINAGENT_OLLAMA_MODEL;
  process.env.FINAGENT_OLLAMA_URL = baseUrl;
  process.env.FINAGENT_OLLAMA_MODEL = 'synthetic-qwen:3b-q4';
  t.after(() => {
    if (prevUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL; else process.env.FINAGENT_OLLAMA_URL = prevUrl;
    if (prevModel === undefined) delete process.env.FINAGENT_OLLAMA_MODEL; else process.env.FINAGENT_OLLAMA_MODEL = prevModel;
  });

  const ai = createAiGateway({ policyFor: () => ({ mode: 'local', allowed_cloud: false }) });

  // 1. The planner rejects a decoded response with no tool call and falls back.
  behavior = 'malformed';
  const malformed = await runCaseAgent({ invoice, covered: true, period: '2026-03', ai, tenant: 'firm-a' });
  assert.equal(malformed.source, 'rules');
  assert.equal(malformed.fallback_reason, 'PROVIDER_FALLBACK');

  // 2. Number invention in draft -> rejected with untrusted_output
  behavior = 'invent-number';
  await assert.rejects(() => local.text({}), { message: 'untrusted_output' });

  // 3. Oversized response (> 32 KiB) -> rejected with response_size and agent falls back to rules
  behavior = 'oversized';
  await assert.rejects(() => local.text({}), { message: 'response_size' });
  const oversizedAgent = await runCaseAgent({ invoice, covered: true, period: '2026-03', ai, tenant: 'firm-a' });
  assert.equal(oversizedAgent.source, 'rules');

  // 4. Timeout -> rejected with timeout
  behavior = 'timeout';
  await assert.rejects(() => local.text({}, { timeoutMs: 25 }), { message: 'timeout' });

  // 5. Connection refused (unused loopback port) -> falls back to rules
  const srv = net.createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const deadPort = srv.address().port;
  await new Promise(r => srv.close(r));
  process.env.FINAGENT_OLLAMA_URL = `http://127.0.0.1:${deadPort}`;
  const refused = await runCaseAgent({ invoice, covered: true, period: '2026-03', ai, tenant: 'firm-a' });
  assert.equal(refused.source, 'rules');
});

test('gateway local bilingual drafts render exact amounts with local-model provenance and reject literals/wrong slots', async t => {
  let mode = 'valid';
  const server = http.createServer((req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'synthetic-qwen:3b-q4' }] }));
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/api/chat') {
        const body = Buffer.concat(chunks).toString('utf8');
        const isHindi = body.includes('जोखिम में ITC') || body.includes('प्रिय');
        let text = isHindi
          ? '{{finding}}\n{{next_step}}\nजोखिम में ITC {{itc_at_risk}}'
          : '{{finding}}\n{{next_step}}\nITC at risk is {{itc_at_risk}}';
        if (mode === 'rupee') text = 'Pay ₹4,500.00 now';
        else if (mode === 'devanagari') text = 'राशि २३,००० रुपये';
        else if (mode === 'wrong-slot') text = '{{finding}}\nWrong slot {{gstr2b_amount}}';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ text }) } }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;
  const prevUrl = process.env.FINAGENT_OLLAMA_URL;
  const prevModel = process.env.FINAGENT_OLLAMA_MODEL;
  process.env.FINAGENT_OLLAMA_URL = `http://127.0.0.1:${port}`;
  process.env.FINAGENT_OLLAMA_MODEL = 'synthetic-qwen:3b-q4';
  t.after(() => {
    if (prevUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL; else process.env.FINAGENT_OLLAMA_URL = prevUrl;
    if (prevModel === undefined) delete process.env.FINAGENT_OLLAMA_MODEL; else process.env.FINAGENT_OLLAMA_MODEL = prevModel;
  });

  const ai = createAiGateway({ policyFor: () => ({ mode: 'local', allowed_cloud: false }) });

  mode = 'valid';
  const en = await ai.generate(invoice, 'vendor', 'en', 'firm-b');
  const hi = await ai.generate(invoice, 'vendor', 'hi', 'firm-b');
  assert.equal(en.source, 'local-model');
  assert.equal(hi.source, 'local-model');
  assert.ok(en.text.includes('₹10,000.00'), en.text);
  assert.ok(hi.text.includes('₹10,000.00'), hi.text);

  for (const bad of ['rupee', 'devanagari', 'wrong-slot']) {
    mode = bad;
    const out = await ai.generate(invoice, 'vendor', 'en', 'firm-b');
    assert.equal(out.source, 'template', bad);
  }
});

test('gateway local failure never reads or calls cloud, including after a cached cloud draft on the same tenant', async t => {
  const realFetch = global.fetch;
  let cloudCalls = 0;
  let readKeyCalls = 0;
  global.fetch = async (url, init) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      cloudCalls++;
      return new Response(JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ text: 'For your review\n{{finding}}\n{{next_step}}\nITC at risk is {{itc_at_risk}}' }) }] } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url, init);
  };
  t.after(() => { global.fetch = realFetch; });

  const srv = net.createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const deadPort = srv.address().port;
  await new Promise(r => srv.close(r));
  const prevUrl = process.env.FINAGENT_OLLAMA_URL;
  const prevModel = process.env.FINAGENT_OLLAMA_MODEL;
  process.env.FINAGENT_OLLAMA_URL = `http://127.0.0.1:${deadPort}`;
  process.env.FINAGENT_OLLAMA_MODEL = 'synthetic-qwen:3b-q4';
  t.after(() => {
    if (prevUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL; else process.env.FINAGENT_OLLAMA_URL = prevUrl;
    if (prevModel === undefined) delete process.env.FINAGENT_OLLAMA_MODEL; else process.env.FINAGENT_OLLAMA_MODEL = prevModel;
  });

  let policy = { mode: 'cloud', allowed_cloud: true };
  const ai = createAiGateway({
    policyFor: () => policy,
    readKey: () => { readKeyCalls++; return 'synthetic-cloud-key'; },
  });

  const cloudDraft = await ai.generate(invoice, 'vendor', 'en', 'firm-switch');
  assert.equal(cloudDraft.source, 'gemini');
  assert.equal(cloudCalls, 1);
  assert.equal(readKeyCalls, 1);

  policy = { mode: 'local', allowed_cloud: true };
  const localFallback = await ai.generate(invoice, 'vendor', 'en', 'firm-switch');
  assert.equal(localFallback.source, 'template');
  assert.equal(cloudCalls, 1);
  assert.equal(readKeyCalls, 1);
});

test('gateway readiness probe=false skips network, probe=true hits loopback GET /api/tags, and fails closed on error', async t => {
  let tagHits = 0;
  let shouldFail = false;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      tagHits++;
      if (shouldFail) {
        res.writeHead(500).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'synthetic-qwen:3b-q4' }] }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;
  const prevUrl = process.env.FINAGENT_OLLAMA_URL;
  process.env.FINAGENT_OLLAMA_URL = `http://127.0.0.1:${port}`;
  t.after(() => { if (prevUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL; else process.env.FINAGENT_OLLAMA_URL = prevUrl; });

  const ai = createAiGateway({ policyFor: () => ({ mode: 'local', allowed_cloud: false }) });

  const unprobed = await ai.readiness('firm-r', { probe: false });
  assert.deepEqual(unprobed, { mode: 'local', reachable: null, status: 'unchecked' });
  assert.equal(tagHits, 0);

  const ok = await ai.readiness('firm-r', { probe: true });
  assert.deepEqual(ok, { mode: 'local', reachable: true, status: 'reachable' });
  assert.equal(tagHits, 1);

  shouldFail = true;
  const failed = await ai.readiness('firm-r', { probe: true });
  assert.equal(failed.mode, 'local');
  assert.equal(failed.reachable, false);
});

test('gateway local dispatch blocks non-loopback allowlist and HTTP redirects', async t => {
  const server = http.createServer((req, res) => {
    res.writeHead(302, { location: 'http://127.0.0.1:9/redirected' }).end(); // portability-fixture: The test explicitly rejects the redirect before any connection.
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;

  const prevUrl = process.env.FINAGENT_OLLAMA_URL;
  const prevAllow = process.env.FINAGENT_OLLAMA_ALLOWLIST;
  const prevModel = process.env.FINAGENT_OLLAMA_MODEL;
  t.after(() => {
    if (prevUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL; else process.env.FINAGENT_OLLAMA_URL = prevUrl;
    if (prevAllow === undefined) delete process.env.FINAGENT_OLLAMA_ALLOWLIST; else process.env.FINAGENT_OLLAMA_ALLOWLIST = prevAllow;
    if (prevModel === undefined) delete process.env.FINAGENT_OLLAMA_MODEL; else process.env.FINAGENT_OLLAMA_MODEL = prevModel;
  });

  process.env.FINAGENT_OLLAMA_MODEL = 'synthetic-qwen:3b-q4';
  process.env.FINAGENT_OLLAMA_URL = `http://127.0.0.1:${port}`;
  const ai = createAiGateway({ policyFor: () => ({ mode: 'local', allowed_cloud: false }) });

  // Redirect must error and fall back to template
  const redirected = await ai.generate(invoice, 'vendor', 'en', 'firm-redir');
  assert.equal(redirected.source, 'template');

  // Non-loopback host even with env allowlist must be blocked by gateway allowlist: ''
  process.env.FINAGENT_OLLAMA_URL = 'https://evil.example:11434'; // portability-fixture: The readiness check rejects this URL before any connection.
  process.env.FINAGENT_OLLAMA_ALLOWLIST = 'evil.example';
  const blocked = await ai.generate(invoice, 'vendor', 'en', 'firm-allow');
  assert.equal(blocked.source, 'template');
});

test('local mode rejects Ollama cloud/remote models in both readiness and draft generation', async t => {
  let tagModels = [{ name: 'qwen3:32b-cloud', remote_host: 'ollama.com' }];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: tagModels }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: { content: JSON.stringify({ text: '{{finding}}\n{{next_step}}' }) } }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;

  const prevUrl = process.env.FINAGENT_OLLAMA_URL;
  const prevModel = process.env.FINAGENT_OLLAMA_MODEL;
  t.after(() => {
    if (prevUrl === undefined) delete process.env.FINAGENT_OLLAMA_URL; else process.env.FINAGENT_OLLAMA_URL = prevUrl;
    if (prevModel === undefined) delete process.env.FINAGENT_OLLAMA_MODEL; else process.env.FINAGENT_OLLAMA_MODEL = prevModel;
  });

  process.env.FINAGENT_OLLAMA_URL = `http://127.0.0.1:${port}`;
  const ai = createAiGateway({ policyFor: () => ({ mode: 'local', allowed_cloud: false }) });

  // 1. Named :cloud or -cloud model is denied before network dispatch
  for (const cloudTag of ['gpt-oss:120b-cloud', 'qwen3:cloud']) {
    process.env.FINAGENT_OLLAMA_MODEL = cloudTag;
    const rdy = await ai.readiness('firm-cloud', { probe: true });
    assert.deepEqual(rdy, { mode: 'local', reachable: false, status: 'LOCAL_CLOUD_MODEL_DENIED' });
    const draft = await ai.generate(invoice, 'vendor', 'en', 'firm-cloud');
    assert.equal(draft.source, 'template');
  }

  // 2. /api/tags entry with remote_host / remote_model / cloud=true is denied
  process.env.FINAGENT_OLLAMA_MODEL = 'local-alias:latest';
  tagModels = [{ name: 'local-alias:latest', remote_host: 'ollama.com' }];
  const remoteRdy = await ai.readiness('firm-cloud', { probe: true });
  assert.deepEqual(remoteRdy, { mode: 'local', reachable: false, status: 'LOCAL_CLOUD_MODEL_DENIED' });
});
