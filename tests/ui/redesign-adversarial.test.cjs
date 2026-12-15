const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const postcss = require('postcss');

const workspaceCss = fs.readFileSync('src/shared/workspace.css', 'utf8');
const shellCss = fs.readFileSync('src/shared/shell.css', 'utf8');
const ledgerJsx = fs.readFileSync('src/features/reconciliation/ReconciliationLedger.jsx', 'utf8');
const gstr3bJsx = fs.readFileSync('src/features/close/Gstr3bCheck.jsx', 'utf8');
const sidebarJsx = fs.readFileSync('src/shared/Sidebar.jsx', 'utf8');

test('adversarial 1: reduced-motion media query forces 0s staff duration token', () => {
  const root = postcss.parse(workspaceCss);
  let foundDurationZero = false;
  root.walkAtRules('media', atRule => {
    if (!atRule.params.includes('prefers-reduced-motion')) return;
    atRule.walkRules(rule => {
      if (rule.selector.includes('.df-shell')) {
        rule.walkDecls('--df-duration', decl => {
          if (/^0m?s$/.test(decl.value.trim())) foundDurationZero = true;
        });
      }
    });
  });
  assert.equal(foundDurationZero, true, 'Expected --df-duration: 0s inside @media (prefers-reduced-motion: reduce)');
});

test('adversarial 2: mobile media query enforces 44px minimum target sizing for staff controls', () => {
  const combined = workspaceCss + '\n' + shellCss;
  const root = postcss.parse(combined);
  let has44pxMinHeight = false;
  let has44pxMinWidth = false;
  root.walkAtRules('media', atRule => {
    if (!atRule.params.includes('max-width')) return;
    atRule.walkDecls('min-height', decl => {
      if (decl.value.includes('44px')) has44pxMinHeight = true;
    });
    atRule.walkDecls('min-width', decl => {
      if (decl.value.includes('44px')) has44pxMinWidth = true;
    });
  });
  assert.equal(has44pxMinHeight, true, 'Expected 44px min-height in mobile media query');
  assert.equal(has44pxMinWidth, true, 'Expected 44px min-width in mobile media query');
});

test('adversarial 3: ledger mobile label copies are aria-hidden and table ARIA roles are preserved', () => {
  const labelSpans = ledgerJsx.match(/<span className="ws-ledger-label"[^>]*>/g) || [];
  assert.equal(labelSpans.length, 3, 'Expected 3 mobile ledger label spans (PR tax, 2B tax, ITC risk)');
  for (const span of labelSpans) {
    assert.match(span, /aria-hidden="true"/, `Mobile label span must be aria-hidden: ${span}`);
  }
  for (const role of ['table', 'rowgroup', 'row', 'columnheader', 'rowheader', 'cell']) {
    assert.match(ledgerJsx, new RegExp(`role="${role}"`), `Missing ARIA role="${role}" in ReconciliationLedger`);
  }
  assert.match(ledgerJsx, /aria-controls="ledger-options"/);
  assert.match(ledgerJsx, /aria-expanded=\{filtersOpen\}/);
});

test('adversarial 4: ISS-008 GSTR-3B missing reason binds aria-invalid, aria-describedby, alert focus, and clears on change', () => {
  assert.match(gstr3bJsx, /aria-invalid=\{reasonError \|\| undefined\}/);
  assert.match(gstr3bJsx, /aria-describedby=\{reasonError \? reasonErrorId : undefined\}/);
  assert.match(gstr3bJsx, /if \(reasonError\) reasonAlert\.current\?\.focus\(\)/);
  assert.match(gstr3bJsx, /id=\{reasonErrorId\}\s+ref=\{reasonAlert\}\s+tabIndex=\{-1\}\s+role="alert"/);
  assert.match(gstr3bJsx, /onChange=\{\(\) => \{ if \(reasonError\) setError\(null\); \}\}/);
});

test('adversarial 5: Sidebar Escape key restores focus to group trigger and resets focused group on navigation', () => {
  assert.match(sidebarJsx, /event\.key !== 'Escape' \|\| drawer/);
  assert.match(sidebarJsx, /closest\('section'\)\?\.querySelector\('\.df-dock-button'\)/);
  assert.match(sidebarJsx, /setFocused\(null\);\s*trigger\.focus\(\)/);
  assert.match(sidebarJsx, /setFocused\(null\);\s*onNavigate\(route\.id\)/);
  assert.match(sidebarJsx, /aria-current=\{currentPage === route\.id \? 'page' : undefined\}/);
});

test('adversarial 6: staff design tokens stay scoped to .df-shell and do not leak to :root', () => {
  const root = postcss.parse(workspaceCss);
  const rootSelectors = [];
  root.walkRules(rule => {
    if (rule.selector.split(',').some(sel => sel.trim() === ':root')) {
      rootSelectors.push(rule.selector);
    }
  });
  assert.deepEqual(rootSelectors, [], 'workspace.css must not define :root rules outside .df-shell');
});
