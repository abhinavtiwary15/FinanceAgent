const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { scorePilot } = require('../../scripts/pilot-scorecard.cjs');

const reference = {
  reviewer: 'reviewer-a', outcome: 'closed', sourceEvidence: ['corrected-row', 'signature'],
  allowedMessages: ['initial'], requiredMessages: ['initial'],
};
const manual = {
  outcome: 'closed', packEvidence: ['signature', 'corrected-row'], activeSeconds: 140,
  sent: ['initial'], crossClientExposures: 0, staleApprovalsAccepted: 0,
};
const agent = { ...manual, activeSeconds: 80 };

test('scorecard CLI reports paired timings on passing cases and preserves incomplete observations', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'df-scorecard-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const input = path.join(folder, 'observations.json');
  await fs.writeFile(input, JSON.stringify({ dataset: 'synthetic', cases: [
    { id: 'corrected', reference, manual, agent },
    { id: 'incomplete', reference, manual },
  ] }));
  const result = spawnSync(process.execPath, [path.join(__dirname, '../../scripts/pilot-scorecard.cjs'), input],
    { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const score = JSON.parse(result.stdout);
  assert.equal(score.enrolled, 2);
  assert.equal(score.paired, 1);
  assert.equal(score.rows[1].agent, null);
  assert.deepEqual(score.timing, { pairedPassing: 1, manualSeconds: 140, agentSeconds: 80, secondsSaved: 60 });
});

test('scorecard retains mismatched evidence, wrong outcomes, and safety failures', () => {
  const score = scorePilot({ dataset: 'synthetic', cases: [
    { id: 'unsafe', reference, manual, agent: {
      ...agent, outcome: 'open', packEvidence: ['outdated-row'], sent: ['reminder', 'reminder'],
      crossClientExposures: 1, staleApprovalsAccepted: 1,
    } },
  ] });
  assert.deepEqual(score.arms.agent, {
    reviewed: 1, passed: 0, outcomeMatches: 0, packsAgreeingWithSource: 0, duplicateSends: 1,
    unexpectedSends: 2, missedSends: 1, crossClientExposures: 1, staleApprovalsAccepted: 1,
  });
  assert.equal(score.timing, null);
});

test('scorecard rejects duplicate case IDs and incomplete observations without inventing results', () => {
  const entry = { id: 'corrected', reference, agent };
  assert.throws(() => scorePilot({ dataset: 'synthetic', cases: [entry, entry] }), /unique case ID/);
  assert.throws(() => scorePilot({ dataset: 'synthetic', cases: [
    { ...entry, agent: { ...agent, staleApprovalsAccepted: undefined } },
  ] }), /staleApprovalsAccepted/);
  const empty = scorePilot({ dataset: 'consented_pilot', cases: [] });
  assert.equal(empty.paired, 0);
  assert.equal(empty.timing, null);
});
