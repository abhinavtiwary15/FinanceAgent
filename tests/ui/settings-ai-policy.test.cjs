const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');

test('SettingsPanel renders the AI Policy section exactly once with role gating and local-only test button', () => {
  const src = fs.readFileSync(path.join(root, 'src/shared/SettingsPanel.jsx'), 'utf8');
  assert.equal((src.match(/tab === 'ai'/g) || []).length, 1, 'Expected exactly one AI tab section');
  assert.equal((src.match(/aria-label="AI Mode"/g) || []).length, 1, 'Expected exactly one AI Mode selector');
  assert.equal((src.match(/Office AI Policy/g) || []).length, 2, 'Expected Office AI Policy heading once in editable and once in read-only branch');
  assert.match(src, /canManageAiPolicy\s*\?/);
  assert.match(src, /activeAiMode === 'local'/);
});

test('InvoiceCase plannerLabels distinguish mixed, local and rules', () => {
  const src = fs.readFileSync(path.join(root, 'src/features/cases/InvoiceCase.jsx'), 'utf8');
  const plannerLine = src.split(/\r?\n/).find(line => line.includes('const plannerLabels'));
  assert.ok(plannerLine, 'Expected plannerLabels in InvoiceCase.jsx');
  assert.match(plannerLine, /'local-model': 'Local model planner'/);
  assert.match(plannerLine, /mixed: 'Local model and rules'/);
  assert.match(plannerLine, /rules: 'Rule-based planner'/);
});

test('Cloud Gemini consent separates draft metadata from investigation amounts', () => {
  const src = fs.readFileSync(path.join(root, 'src/shared/SettingsPanel.jsx'), 'utf8');
  assert.match(src, /Drafts send placeholders, language, audience and mismatch type/);
  assert.match(src, /Investigations can send the filing period, ITC-at-risk amount, aggregate vendor counts/);
  assert.match(src, /Invoice numbers, vendor names and GSTINs are not sent/);
  assert.doesNotMatch(src, /no invoice amounts/i);
});

test('Legacy local planner provenance is qualified at both display sites', () => {
  const src = fs.readFileSync(path.join(root, 'src/features/cases/InvoiceCase.jsx'), 'utf8');
  assert.match(src, /Local model label recorded before correction. Step provenance unverified./);
  assert.match(src, /entry.source === 'local-model' && investigation.planner_provenance_version !== 1 \? legacyLocalProvenance/);
  assert.match(src, /investigation.source === "local-model" && investigation.planner_provenance_version !== 1 \? legacyLocalProvenance/);
});

test('InvoiceCase renders per-step fallback_reason only when present and PlannerStep is typed', () => {
  const src = fs.readFileSync(path.join(root, 'src/features/cases/InvoiceCase.jsx'), 'utf8');
  assert.match(src, /entry\.fallback_reason\s*&&/);
  const types = fs.readFileSync(path.join(root, 'src/shared/api-types.d.ts'), 'utf8');
  assert.match(types, /interface PlannerStep[\s\S]*fallback_reason\?: string;/);
});
