const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

test('Three.js scenes and PDF generators are lazy-loaded and 4 MB Material Symbols font is replaced with inline icons', () => {
  const indexCss = fs.readFileSync('src/shared/index.css', 'utf8');
  assert.doesNotMatch(indexCss, /material-symbols/i, 'CSS must not bundle Material Symbols font');

  const reportsJsx = fs.readFileSync('src/features/reports/ReportsAnalytics.jsx', 'utf8');
  assert.doesNotMatch(reportsJsx, /material-symbols-outlined/, 'ReportsAnalytics should use inline Lucide icons');
  assert.doesNotMatch(reportsJsx, /^\s*import\s+\{[^}]*renderReport[^}]*\}\s+from\s+['"]\.\/reports\.mjs['"]/m,
    'ReportsAnalytics should dynamically import ./reports.mjs on PDF generation');
  assert.match(reportsJsx, /import\(['"]\.\/reports\.mjs['"]\)/);

  const ledgerVisual = fs.readFileSync('src/features/landing/LedgerVisual.jsx', 'utf8');
  assert.match(ledgerVisual, /lazy\(\s*\(\)\s*=>\s*import\(['"]\.\/FinancialLedgerScene\.jsx['"]\)\s*\)/);

  const closePack = fs.readFileSync('src/features/close/ClosePackPanel.jsx', 'utf8');
  assert.match(closePack, /import\(['"]\.\/close-pack-pdf\.mjs['"]\)/);

  const landingCss = fs.existsSync('dist/assets') ? fs.readdirSync('dist/assets') : [];
  assert.equal(landingCss.some(file => file.startsWith('material-symbols-outlined')), false,
    'Built dist/assets must not contain the 4 MB material-symbols-outlined font');
});
