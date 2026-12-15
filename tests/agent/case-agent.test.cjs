const assert = require('node:assert/strict');
const test = require('node:test');
const { runCaseAgent } = require('../../server/services/case-agent');

test('case agent rejects out-of-scope calls and uses an evidence-based fallback', async () => {
  const input = {
    invoice: { mismatch_type: 'DUPLICATE_CLAIM', invoice_id: 'fixture' },
    covered: true, period: '2026-03', outreach: null,
  };
  const result = await runCaseAgent({
    ...input,
    choose: async () => ({ parts: [{ functionCall: { name: 'send_mail', args: { invoice_id: 'another-case' } } }] }),
  });
  assert.equal(result.source, 'rules');
  assert.equal(result.action, 'assign_internal_review');
  assert.deepEqual(result.trace.map(step => step.tool), ['inspect_statement', 'compare_invoice', 'assign_internal_review']);
  assert.equal(result.draft, null);
});

test('Gemini tool requests include verified tool results and exclude invoice identifiers', async t => {
  const prior = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'fixture-key';
  t.after(() => {
    if (prior === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prior;
  });
  const names = ['compare_invoice', 'inspect_statement', 'prepare_outreach'];
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    const name = names[requests.length];
    assert.ok(body.toolConfig.functionCallingConfig.allowedFunctionNames.includes(name));
    requests.push(body);
    return Response.json({ candidates: [{ finishReason: 'STOP',
      content: { role: 'model', parts: [{ functionCall: { name, args: {} } }] } }] });
  });
  const result = await runCaseAgent({
    invoice: { mismatch_type: 'MISSING_IN_2B', invoice_number: 'private-fixture-invoice', invoice_id: 'private-row' },
    covered: true, period: '2026-03', outreach: null,
  });
  assert.equal(result.source, 'gemini');
  assert.equal(result.action, 'prepare_outreach');
  assert.equal(requests.length, 3);
  assert.doesNotMatch(JSON.stringify(requests), /private-fixture-invoice|private-row/);
  const parts = requests[2].contents.flatMap(message => message.parts);
  assert.deepEqual(parts.filter(part => part.functionResponse).map(part => part.functionResponse.name),
    ['compare_invoice', 'inspect_statement']);
});

test('mailbox state is available as a verified tool result without mail identifiers or content', async () => {
  const calls = [];
  const names = ['inspect_outreach', 'compare_invoice', 'inspect_statement', 'wait_for_statement'];
  const result = await runCaseAgent({
    invoice: { mismatch_type: 'MISSING_IN_2B', invoice_number: 'PRIVATE-INVOICE', invoice_id: 'PRIVATE-ROW' },
    covered: true, period: '2026-03',
    outreach: {
      recipient: 'private@example.test', subject: 'PRIVATE-SUBJECT', reply_id: 'PRIVATE-MESSAGE',
      messages: [{ kind: 'first', state: 'sent', body: 'PRIVATE-BODY', thread_id: 'PRIVATE-THREAD' },
        { kind: 'reminder', state: 'canceled', reason: 'reply_received' }],
    },
    choose: async (allowed, contents, timeout) => {
      const name = names[calls.length];
      assert.ok(allowed.includes(name));
      assert.ok(timeout > 0 && timeout <= 8000);
      calls.push(structuredClone(contents));
      return { role: 'model', parts: [{ functionCall: { name, args: {} } }] };
    },
  });
  assert.equal(result.source, 'gemini');
  assert.equal(result.action, 'wait_for_statement');
  assert.deepEqual(result.trace[0], { tool: 'inspect_outreach', result: {
    first_email: 'sent', reminder: 'canceled', supplier_replied: true, approval_withdrawn: false,
    response_window_closed: false, delivery_needs_review: false, approval_expired: false,
  } });
  assert.deepEqual(calls.at(-1)[2].parts[0].functionResponse.response, result.trace[0].result);
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE-|private@example/);
  console.log('Planner mailbox evidence: first sent | reminder canceled | supplier replied | no mail contents or identifiers');
});

test('a tool call with array arguments falls back to rules', async () => {
  let calls = 0;
  const result = await runCaseAgent({
    invoice: { mismatch_type: 'DUPLICATE_CLAIM' }, covered: true, period: '2026-03',
    choose: async allowed => {
      calls++;
      return { role: 'model', parts: [{ functionCall: { name: allowed[0], args: [] } }] };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.source, 'rules');
  assert.equal(result.action, 'assign_internal_review');
});

test('the outreach tool shares the investigation deadline with the other tools', async t => {
  const times = [0, 100, 11000, 22100, 30001];
  t.mock.method(performance, 'now', () => times.shift());
  const timeouts = [];
  const result = await runCaseAgent({
    invoice: { mismatch_type: 'MISSING_IN_2B' }, covered: true, period: '2026-03',
    outreach: { messages: [{ kind: 'first', state: 'sent' }] },
    choose: async (allowed, _contents, timeout) => {
      timeouts.push(timeout);
      return { role: 'model', parts: [{ functionCall: { name: allowed[0], args: {} } }] };
    },
  });
  assert.deepEqual(timeouts, [8000, 8000, 7900]);
  assert.equal(result.source, 'rules');
  assert.equal(result.action, 'wait_for_statement');
});

test('multi-step loop enforces max 5 steps even when 6 read-only tools are available', async () => {
  let calls = 0;
  const result = await runCaseAgent({
    invoice: { mismatch_type: 'MISSING_IN_2B', invoice_number: 'SENSITIVE-INV', invoice_id: 'SENSITIVE-PR', itc_at_risk: 5000 },
    covered: true,
    period: '2026-03',
    outreach: {
      recipient: 'secret-vendor@example.test',
      subject: 'SECRET-SUBJECT',
      reply_id: 'SECRET-REPLY-ID',
      messages: [{ kind: 'first', state: 'sent', body: 'SECRET-BODY', thread_id: 'SECRET-THREAD' }],
    },
    caseSummary: { evidence_version: 1, case_status: 'open' },
    vendorHistory: { total_invoices: 5, clean_matches: 2, mismatches: 3, missing_in_2b: 2, amount_mismatches: 1, timing_differences: 0, duplicate_claims: 0 },
    priorPeriodStatus: { prior_cases: 1, open_in_prior_period: true, latest_prior_period: '2026-02', latest_status: 'open' },
    choose: async (allowed, contents) => {
      calls++;
      assert.doesNotMatch(JSON.stringify(contents), /SENSITIVE-|secret-vendor|SECRET-/);
      // On steps 1..4 always pick an unused read-only tool; on step 5 only terminal/propose_next_action are allowed.
      const readOnly = ['inspect_statement', 'compare_invoice', 'inspect_outreach', 'get_case_summary', 'get_vendor_history', 'get_prior_period_status'];
      const nextTool = readOnly.find(t => allowed.includes(t));
      if (nextTool) return { role: 'model', parts: [{ functionCall: { name: nextTool, args: {} } }] };
      const terminal = allowed.find(t => t !== 'propose_next_action');
      return { role: 'model', parts: [{ functionCall: { name: 'propose_next_action', args: { action: terminal } } }] };
    },
  });
  assert.equal(calls, 5);
  assert.equal(result.steps.length, 5);
  assert.equal(result.source, 'gemini');
  assert.equal(result.action, 'wait_for_statement');
  assert.equal(result.steps[4].tool, 'propose_next_action');
  assert.deepEqual(result.steps[4].args, { action: 'wait_for_statement' });
  assert.ok(result.steps.every(s => s.source === 'gemini' && typeof s.summary === 'string' && s.summary.length > 0));
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE-|secret-vendor|SECRET-/);
});

test('multi-step loop rejects hostile selections (zero/multi/unknown/__proto__/invalid propose_next_action) and falls back mid-loop', async () => {
  const baseInput = {
    invoice: { mismatch_type: 'DUPLICATE_CLAIM', invoice_id: 'fx' },
    covered: true,
    period: '2026-03',
    outreach: null,
    caseSummary: { evidence_version: 1, case_status: 'open' },
    vendorHistory: { total_invoices: 2, clean_matches: 1, mismatches: 1, missing_in_2b: 0, amount_mismatches: 0, timing_differences: 0, duplicate_claims: 1 },
    priorPeriodStatus: { prior_cases: 0, open_in_prior_period: false, latest_prior_period: null, latest_status: null },
  };

  // Hostile payloads on step 1
  const hostilePayloads = [
    { role: 'model', parts: [{ text: 'zero tools' }] }, // zero-tool
    { role: 'model', parts: [{ functionCall: { name: 'inspect_statement', args: {} } }, { functionCall: { name: 'compare_invoice', args: {} } }] }, // multi-tool
    { role: 'model', parts: [{ functionCall: { name: 'send_email', args: {} } }] }, // mutating/unlisted tool
    { role: 'model', parts: [{ functionCall: { name: 'inspect_statement', args: JSON.parse('{"__proto__":{"polluted":true}}') } }] }, // __proto__ injection
    { role: 'model', parts: [{ functionCall: { name: 'propose_next_action', args: { action: 'request_ca_review' } } }] }, // invalid proposal for duplicate
  ];

  for (const bad of hostilePayloads) {
    let calls = 0;
    const res = await runCaseAgent({
      ...baseInput,
      choose: async () => {
        calls++;
        return bad;
      },
    });
    assert.equal(calls, 1);
    assert.equal(res.source, 'rules');
    assert.equal(res.action, 'assign_internal_review');
    assert.ok(res.steps.every(s => s.source === 'rules'));
  }

  // Mid-loop Gemini error after step 1 succeeds: step 1 keeps source='gemini', remaining steps get source='rules', overall source='rules'
  let stepCount = 0;
  const midLoop = await runCaseAgent({
    ...baseInput,
    choose: async allowed => {
      stepCount++;
      if (stepCount === 1) return { role: 'model', parts: [{ functionCall: { name: allowed[0], args: {} } }] };
      throw new Error('Upstream Gemini 503');
    },
  });
  assert.equal(midLoop.source, 'rules');
  assert.equal(midLoop.action, 'assign_internal_review');
  assert.equal(midLoop.steps[0].source, 'gemini');
  assert.equal(midLoop.steps.at(-1).source, 'rules');
});
