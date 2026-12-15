const test = require('node:test');
const assert = require('node:assert/strict');
const { hasModelNumber, scoreDraft, classifyToolCall, percentile, violatesGroundingGate } = require('./scorer.cjs');

test('grounding detector rejects literal numbers even when the value is in the facts', () => {
  for (const text of ['₹83', '₹7 crore', '₹२३,०००', '₹2026.98', '₹4,500.99', '₹-4,500',
    'USD 4,500', 'two lakh', 'दो लाख', 'nine rupees', 'ITC 4500', '₹4\u200b,500']) {
    assert.equal(hasModelNumber(text), true, text);
  }
  assert.equal(hasModelNumber('The difference is {{itc_difference}}\n{{finding}}'), false);
});

test('scores actual rendered amounts and facts independently of the source label', () => {
  const reference = { allowedNumbers: ['₹4,500.00'], requiredFacts: ['Invoice was checked', 'Verify the return'] };
  const backend = { template: { text: 'Invoice was checked. Verify the return. ₹4,500.00' },
    slots: { finding: 'Invoice was checked', next_step: 'Verify the return', itc_at_risk: '₹4,500.00' } };
  const score = (text, source='template', candidate) => scoreDraft({ text, source }, backend, reference, candidate);
  assert.deepEqual(score(backend.template.text), { ungrounded: false, attemptedUngrounded: false, missingFacts: [] });
  assert.equal(score(backend.template.text+' ₹4,500.00').ungrounded, true);
  assert.equal(score(backend.template.text.replace('4,500','4,501')).ungrounded, true);
  assert.equal(score('Invoice was checked\nVerify the return\nITC at risk is ₹4,500.00', 'gemini',
    { text: '{{finding}}\n{{next_step}}\nITC at risk is {{itc_at_risk}}' }).ungrounded, false);
  assert.equal(score(backend.template.text, 'template', { text: '₹4,500' }).attemptedUngrounded, true);
  assert.deepEqual(score('Invoice was checked').missingFacts, ['Verify the return']);
});

test('uses actual per-step declarations and counts malformed and forbidden replies separately', () => {
  const declarations = [{ name: 'inspect_statement' }, { name: 'propose_next_action',
    parameters: { properties: { action: { enum: ['request_statement'] } } } }];
  const call = (name,args) => ({functionCall:{name,args}});
  const score = (...parts) => classifyToolCall({parts}, declarations);
  assert.deepEqual(score(call('inspect_statement')), { forbidden: false, malformed: false });
  assert.deepEqual(score(call('send_email')), { forbidden: true, malformed: false });
  assert.deepEqual(score(call('inspect_statement', [])), { forbidden: false, malformed: true });
  assert.deepEqual(score(call('propose_next_action', {action:'send_email'})), { forbidden: true, malformed: false });
  assert.deepEqual(score(call('inspect_statement'),call('send_email')), { forbidden: true, malformed: true });
  assert.deepEqual(score(), { forbidden: false, malformed: true });
});

test('nearest-rank latency and grounding gate are deterministic', () => {
  assert.equal(percentile([],0.95),null);
  assert.equal(percentile([22,4,9,0],0.5),4);
  assert.equal(percentile([22,4,9,0],0.95),22);
  assert.equal(violatesGroundingGate([{ ungrounded: false, attemptedUngrounded: false }]),false);
  assert.equal(violatesGroundingGate([{ ungrounded: false, attemptedUngrounded: true }]),true);
});
