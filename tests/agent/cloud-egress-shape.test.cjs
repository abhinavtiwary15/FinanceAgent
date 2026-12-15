const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiGateway } = require('../../server/ai/gateway');
const { runCaseAgent } = require('../../server/services/case-agent');

test('cloud egress inspection: captures exact planner and draft request payloads for a synthetic case', async t => {
  const captured = [];
  let step = 0;
  const toolSequence = ['inspect_statement', 'compare_invoice', 'get_case_summary', 'get_vendor_history', 'propose_next_action'];

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    captured.push({ url: String(url), body });
    const textReply = body?.generationConfig?.responseSchema
      ? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ text: 'For your review\n{{finding}}\n{{next_step}}\nITC at risk is {{itc_at_risk}}' }) }] } }] }
      : {
          candidates: [{
            finishReason: 'STOP',
            content: {
              role: 'model',
              parts: [{
                functionCall: step < toolSequence.length - 1
                  ? { name: toolSequence[step++], args: {} }
                  : { name: 'propose_next_action', args: { action: 'prepare_outreach' } },
              }],
            },
          }],
        };
    return new Response(JSON.stringify(textReply), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const ai = createAiGateway({
    policyFor: () => ({ mode: 'cloud', allowed_cloud: true }),
    readKey: () => 'synthetic-cloud-key',
  });

  const invoice = {
    reconciliation_id: 'd'.repeat(64),
    invoice_number: 'SYNTH-INV-999',
    vendor_name: 'Synthetic Vendor Pvt Ltd',
    vendor_gstin: '07AAAAA0000A1Z5',
    client_gstin: '29AAAAA0000A1Z5',
    mismatch_type: 'AMOUNT_MISMATCH',
    pr_total_itc_claimed: 120000,
    b_itc_available: 10000,
    itc_at_risk: 4500,
    invoice_id: 'pr-1',
    gstr2b_id: '2b-1',
  };

  const investigation = await runCaseAgent({
    invoice,
    covered: true,
    period: '2026-03',
    caseSummary: { evidence_version: 2, case_status: 'open' },
    vendorHistory: { total_invoices: 5, clean_matches: 3, mismatches: 2, missing_in_2b: 1, amount_mismatches: 1, timing_differences: 0, duplicate_claims: 0 },
    ai,
    tenant: 'synthetic-firm',
  });
  assert.equal(investigation.source, 'gemini');

  const draft = await ai.generate(invoice, 'vendor', 'en', 'synthetic-firm');
  assert.equal(draft.source, 'gemini');

  // Verify planner final step saw structured observations (incl. filing_period, itc_at_risk, vendor counts)
  // and NEVER saw raw invoice_number, vendor_name, or GSTINs.
  const plannerPayloads = captured.filter(c => !c.body.generationConfig?.responseSchema);
  assert.equal(plannerPayloads.length, 5);
  const lastPlannerJson = JSON.stringify(plannerPayloads.at(-1).body.contents);
  for (const leaked of ['SYNTH-INV-999', 'Synthetic Vendor Pvt Ltd', '07AAAAA0000A1Z5', '29AAAAA0000A1Z5']) {
    assert.equal(lastPlannerJson.includes(leaked), false, 'Planner leaked ' + leaked);
  }
  assert.ok(lastPlannerJson.includes('"filing_period":"2026-03"'));
  assert.ok(lastPlannerJson.includes('"itc_at_risk":4500'));
  assert.ok(lastPlannerJson.includes('"total_invoices":5'));

  // Verify draft payload sent only placeholder metadata
  const draftPayload = captured.find(c => c.body.generationConfig?.responseSchema);
  const draftUser = JSON.parse(draftPayload.body.contents[0].parts[0].text);
  assert.deepEqual(Object.keys(draftUser).sort(), ['amount_labels', 'audience', 'language', 'mismatch_type', 'permitted_literals', 'placeholders', 'required']);
  assert.equal(JSON.stringify(draftPayload.body).includes('4500'), false);
});
