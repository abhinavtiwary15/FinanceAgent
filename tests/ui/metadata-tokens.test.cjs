const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

test('G06 source metadata and design tokens match shipped assets', async t => {
  const { brand } = await import('../../src/shared/brand.mjs');
  if (!fs.existsSync('public' + brand.logo.favicon) || !fs.existsSync('public' + brand.logo.socialImage)) {
    t.skip('Skipped in public export: requires omitted binary image assets.');
    return;
  }
  assert.equal(brand.name, 'FinAgent');
  assert.ok(brand.description.trim());
  assert.equal(brand.browserTitle, brand.name);
  assert.equal(brand.repositoryUrl, 'https://github.com/abhinavtiwary15/FinanceAgent');
  assert.equal(brand.publicUrl, 'https://finagent-demo.onrender.com/');
  assert.equal(new URL(brand.publicUrl).protocol, 'https:');
  assert.ok(brand.logo.socialImageAlt.trim());
  assert.ok(fs.existsSync('public' + brand.logo.favicon));
  assert.ok(fs.existsSync('public' + brand.logo.socialImage));
  const html = fs.readFileSync('index.html', 'utf8');
  assert.doesNotMatch(html, /decisionforge-eosin\.vercel\.app/i);
  assert.match(html, /<title>FinAgent<\/title>/);
  assert.match(html, /rel="canonical" href="https:\/\/finagent-demo\.onrender\.com\/"/);
  assert.match(html, /property="og:title" content="FinAgent/);
  assert.match(html, /property="og:url" content="https:\/\/finagent-demo\.onrender\.com\/"/);
  assert.match(html, /property="og:image" content="https:\/\/finagent-demo\.onrender\.com\/finagent-social\.png"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /name="twitter:url" content="https:\/\/finagent-demo\.onrender\.com\/"/);
  assert.match(html, /name="twitter:image" content="https:\/\/finagent-demo\.onrender\.com\/finagent-social\.png"/);
  const docs = fs.readFileSync('src/features/docs/Documentation.jsx', 'utf8');
  const guides = fs.readFileSync('src/features/docs/guides.mjs', 'utf8');
  assert.doesNotMatch(docs + guides, /DecisionForge/);
  const css = fs.readFileSync('src/shared/index.css', 'utf8');
  const design = fs.readFileSync('docs/DESIGN.md', 'utf8');
  for (const [, token] of css.matchAll(/--color-\w+: (#[\dA-F]{6});/g)) assert.ok(design.includes(token));
  console.log('HTML metadata, favicon and social image present. Design tokens match CSS.');
});

test('F-046 removes Coming Soon buttons and non-functional Thresholds/Integrations preview tabs', () => {
  const vendor = fs.readFileSync('src/features/vendors/VendorManagement.jsx', 'utf8');
  assert.doesNotMatch(vendor, /coming soon/i);
  assert.doesNotMatch(vendor, /BATCH NOTICE SUPPLIERS/i);
  assert.doesNotMatch(vendor, /Ledger sync is not yet available/i);

  const settings = fs.readFileSync('src/shared/SettingsPanel.jsx', 'utf8');
  assert.doesNotMatch(settings, /thresholds/i);
  assert.doesNotMatch(settings, /integrations/i);
  assert.doesNotMatch(settings, /preview[- ]only/i);
});
