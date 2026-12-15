const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const source = name => readFileSync(`src/${name}`, 'utf8');

test('H01/H02 report has an empty state and gates export on available data', () => {
  const report = source('features/reports/ReportsAnalytics.jsx');
  assert.doesNotMatch(report, /23921|14990|5081|3584|1980|1472/);
  assert.match(report, /No reconciliation data for the selected scope/);
  assert.match(report, /Data quality unavailable\. PDF export is disabled/);
  assert.match(report, /if \(!exportAllowed\) return/);
});

test('H04/G05 dashboard validates filing months and scopes mismatch totals and quality flags', () => {
  const dashboard = source('features/reconciliation/DashboardOverview.jsx');
  assert.doesNotMatch(dashboard, /month: '2026-0[123]'/);
  const financialView = source('shared/FinancialView.jsx');
  const validator = financialView.match(/export function isFilingMonth\(value\) \{\s*return (\/[^/]+\/)\.test\(safeStr\(value\)\);\s*\}/);
  assert.ok(validator, 'filing months should use the shared month validator');
  const monthPattern = new RegExp(validator[1].slice(1, validator[1].lastIndexOf('/')));
  for (const month of ['2026-01', '2026-02', '2026-12']) assert.equal(monthPattern.test(month), true);
  for (const month of ['2026-00', '2026-13', '2026-1']) assert.equal(monthPattern.test(month), false);
  assert.match(dashboard, /rows\.filter\(row => isFilingMonth\(row\.filing_period\)\)/);
  assert.match(dashboard, /No dated filing periods for this scope\./);

  const categoryStart = dashboard.indexOf('const categories = [');
  const categoryEnd = dashboard.indexOf('];', categoryStart);
  assert.notEqual(categoryStart, -1);
  assert.notEqual(categoryEnd, -1);
  const categoryKeys = [...dashboard.slice(categoryStart, categoryEnd).matchAll(/(?:\[|,)\s*'([a-z0-9_]+_count)'/g)]
    .map(([, key]) => key);
  assert.deepEqual(categoryKeys, [
    'missing_in_2b_count', 'amount_mismatch_count', 'timing_difference_count',
    'duplicate_claim_count', 'missing_in_register_count',
  ]);
  assert.match(dashboard, /const displayed = selectedClient \? clients\.filter\(client => client\.client_gstin === selectedClient\) : clients;/);
  assert.match(dashboard, /count: displayed\.reduce\(\(sum, client\) => sum \+ safeInt\(client\[key\]\), 0\)/);
  assert.match(dashboard, /const mismatches = distribution\.reduce\(\(sum, category\) => sum \+ category\.count, 0\);/);
  assert.match(dashboard, /const flags = \(quality\.data \|\| \[\]\)\.filter\(flag => !selectedClient \|\| flag\.client_gstin === selectedClient\);/);
  assert.match(dashboard, /formatCount\(flags\.length\) \+ ' flags in this scope\.'/);
});

test('H05/H06 attribution needs a preparer and the browser clock is not a score date', () => {
  const profile = [source('shared/AppDataContext.jsx'), source('shared/Sidebar.jsx'), source('shared/SettingsPanel.jsx'), source('features/reports/ReportsAnalytics.jsx'), source('features/reports/reports.mjs')].join('');
  assert.doesNotMatch(profile, /ASHOK KAPOOR|CA-2026-987123/i);
  assert.match(profile, /Enter a preparer name before saving/);
  assert.match(profile, /if \(profile\?\.name\?\.trim\(\)\)/);
  assert.doesNotMatch(source('features/cases/InvoiceDetail.jsx'), /Audit Scored.*new Date/);
});

test('H03 benchmark only pairs measured rows and rejects legacy fallback markers', async () => {
  const { benchmarkSeries } = await import('../../src/features/reports/benchmark.mjs');
  const measurements = [{ Scale: 500, Backend: 'pandas', 'Time (s)': 8 }, { Scale: 500, Backend: 'cudf', 'Time (s)': 2 }];
  const [pair] = benchmarkSeries(measurements);
  assert.equal(pair.pandas / pair.cudf, 4);
  assert.equal(pair.unverified, true);
  assert.deepEqual(benchmarkSeries([{ ...measurements[0], _isFallback: true }, measurements[1]]), []);
  assert.deepEqual(benchmarkSeries([measurements[0]]), []);
  for (const file of ['features/reconciliation/RiskAnalysis.jsx', 'features/reports/ReportsAnalytics.jsx']) {
    assert.doesNotMatch(source(file), /6\.96|0\.853378|0\.122595/);
    assert.match(source(file), /Unverified provenance/);
  }
});

test('E01 demo UI advertises provenance and gates exports', () => {
  assert.match(source('App.jsx'), /DEMO DATA/);
  assert.match(source('App.jsx'), /Live data unavailable/);
  assert.match(source('features/reports/ReportsAnalytics.jsx'), /source === 'live'/);
});
