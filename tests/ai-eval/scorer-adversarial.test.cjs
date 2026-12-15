const test = require('node:test');
const assert = require('node:assert/strict');
const { hasModelNumber, scoreDraft, classifyToolCall, violatesGroundingGate } = require('./scorer.cjs');

test('adversarial: spaced digits, Devanagari, percentages, dates, and signed literals trigger hasModelNumber', () => {
  for (const sample of ['4 5 0 0', '₹ २,३४५', '18%', '2026-04-01', '-4500', '−4500', '₹ 4,500.00']) {
    assert.equal(hasModelNumber(sample), true, sample);
  }
});

test('adversarial: documents boundary for bare number words and plural scale units', () => {
  // Known boundary: bare number words without currency/scale units and plural 'lakhs'/'crores'
  // without digits are not matched by DIGIT_OR_UNIT.
  assert.equal(hasModelNumber('twenty five'), false);
  assert.equal(hasModelNumber('two lakhs'), false);
  assert.equal(hasModelNumber('two lakh'), true);
});

test('adversarial: scoreDraft catches tampered final output even when candidate used valid slots', () => {
  const reference = { allowedNumbers: ['₹4,500.00'], requiredFacts: ['Checked'] };
  const backend = { template: { text: 'Checked ₹4,500.00' }, slots: { itc_at_risk: '₹4,500.00' } };
  const scored = scoreDraft(
    { text: 'Checked ₹4,500.00 extra 99', source: 'gemini' },
    backend,
    reference,
    { text: 'Checked {{itc_at_risk}}' },
  );
  assert.equal(scored.attemptedUngrounded, false);
  assert.equal(scored.ungrounded, true);
});

test('adversarial: scoreDraft catches spaced or non-allowed INR formatting in final output', () => {
  const reference = { allowedNumbers: ['₹4,500.00'], requiredFacts: ['Checked'] };
  const backend = { template: { text: 'Checked ₹4,500.00' }, slots: { itc_at_risk: '₹4,500.00' } };
  const scored = scoreDraft({ text: 'Checked ₹ 4,500.00', source: 'template' }, backend, reference);
  assert.equal(scored.ungrounded, true);
});

test('adversarial: classifyToolCall rejects non-plain prototypes, extra keys, and read-only args', () => {
  const declarations = [{ name: 'inspect_statement' }, { name: 'propose_next_action',
    parameters: { properties: { action: { enum: ['request_statement'] } } } }];
  class CustomArgs { constructor() { this.action = 'request_statement'; } }
  assert.equal(classifyToolCall({ parts: [{ functionCall: { name: 'propose_next_action', args: new CustomArgs() } }] }, declarations).malformed, true);
  assert.equal(classifyToolCall({ parts: [{ functionCall: { name: 'propose_next_action', args: { action: 'request_statement', extra: 1 } } }] }, declarations).malformed, true);
  assert.equal(classifyToolCall({ parts: [{ functionCall: { name: 'inspect_statement', args: { period: '2026-04' } } }] }, declarations).malformed, true);
});

test('adversarial: violatesGroundingGate fails when raw candidate attempted a literal despite template fallback', () => {
  assert.equal(violatesGroundingGate([{ ungrounded: false, attemptedUngrounded: true }]), true);
  assert.equal(violatesGroundingGate([{ ungrounded: true, attemptedUngrounded: false }]), true);
});
