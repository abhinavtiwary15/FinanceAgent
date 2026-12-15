const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const puppeteer = require('puppeteer-core');
const { once } = require('node:events');
const test = require('node:test');

const client = '29BBBBB1111B2Z6';
const empty = '27AAAAA0000A1Z5';
const id = 'e'.repeat(64);
const invoice = {
  reconciliation_id: id, client_gstin: client, vendor_gstin: '07AAAAA0000A1Z5', vendor_name: 'हिन्दी कंपनी',
  invoice_number: 'IN-1', mismatch_type: 'MISSING_IN_2B', risk_label: 'HIGH', itc_at_risk: 100,
  pr_total_itc_claimed: 100,
};
const pageAt = (rows, offset = 0, limit = 25) => ({ data: rows, total: rows.length ? 50 : 0, offset, limit });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const rowList = Array.from({ length: 50 }, (_, index) => ({
  ...invoice, invoice_number: index === 0 ? '=CLIENT-ID' : 'IN-' + (index + 1),
  reconciliation_id: index.toString(16).padStart(64, '0'),
}));

test('G01–G04 H08 browser scoping, pagination, hash history, dialog, clipboard and real exports', { timeout: 60000 }, async t => {
  const app = express();
  const mockApi = express.Router();
  mockApi.get('/client-intake', (req, res) => req.get('Authorization') === 'Intake ' + 'x'.repeat(43)
    ? res.json({ client, period: '2026-03', kinds: ['pr'], receipts: [{ kind: 'pr', status: 'staged', import_id: 'fixture-receipt' }] })
    : res.sendStatus(404));
  const requests = [];
  let oldRequestClosed = false;
  let reconciliationOutage = false;
  let clientsUnavailable = false;
  let vendors = [];
  let vendorsDelayed = false;
  let caseRecord = null;
  const qualityId = 'f'.repeat(64);
  const duplicateId = 'd'.repeat(64);
  const qualityInvoice = { ...invoice, reconciliation_id: qualityId, invoice_number: 'MISSING-AMOUNT',
    mismatch_type: null, flag_type: 'UNKNOWN_AMOUNT', validation_error: 'The register amount is missing.' };
  const duplicateInvoice = { ...invoice, reconciliation_id: duplicateId, invoice_number: 'DUPLICATE-1',
    mismatch_type: 'DUPLICATE_CLAIM', case_evidence_archived: true, invoice_id: 'extra-register-row' };
  const downloads = await fs.mkdtemp(path.join(os.tmpdir(), 'df-browser-downloads-'));
  mockApi.get('/session', (req, res) => req.get('Authorization') === 'Bearer browser-test-token'
    ? res.json({ tenant: 'browser-test', imports_enabled: true, clients: [client, empty] }) : res.status(401).json({ error: 'Access denied.' }));
  mockApi.get('/health', (_, res) => res.json({ status: 'ok' }));
  mockApi.get('/clients', (_, res) => clientsUnavailable
    ? res.status(503).json({ error: 'Fixture clients unavailable.' })
    : res.json([client, empty].map(client_gstin => ({ client_gstin }))));
  mockApi.get('/vendor-summary', async (_, res) => {
    if (vendorsDelayed) await delay(1200);
    res.json(vendors);
  });
  mockApi.get('/benchmark', (_, res) => res.json([]));
  mockApi.get('/data-quality', (req, res) => req.query.client_gstin === empty
    ? res.status(503).json({ error: 'Fixture quality unavailable' }) : res.json([qualityInvoice]));
  mockApi.get('/analytics/risk-by-client', (_, res) => res.json([]));
  mockApi.get('/analytics/trend', (req, res) => res.json(req.query.client_gstin === empty ? [] : [{ filing_period: '2025-01' }]));
  mockApi.get('/reconciliation', (req, res) => {
    if (reconciliationOutage) return res.status(503).json({ error: 'Fixture reconciliation outage' });
    const { search, client_gstin, exclude_clean } = req.query;
    if (req.query.source === 'local') return res.json({ ...pageAt([invoice]), total: 1, source: 'imported_locally' });
    const limit = Number(req.query.limit);
    const offset = Number(req.query.offset);
    requests.push({ search, client_gstin, limit, offset });
    if (search === 'old') {
      res.on('close', () => { oldRequestClosed = !res.writableEnded; });
      setTimeout(() => { if (!res.destroyed) res.json(pageAt([{ ...invoice, invoice_number: 'STALE-OLD' }], offset, limit)); }, 700);
      return;
    }
    if (client_gstin === empty) return res.json(pageAt([], offset, limit));
    if (search === 'new') return res.json({ ...pageAt([{ ...invoice, invoice_number: 'FRESH-NEW' }], offset, limit), total: 1 });
    if (exclude_clean) return res.json({ ...pageAt([invoice], offset, limit), total: 1 });
    res.json(pageAt(rowList.slice(offset, offset + limit), offset, limit));
  });
  mockApi.get('/exports', (req, res) => {
    if (req.query.source === 'local' && req.query.type === 'summary') {
      return res.json({ snapshot_at: '2026-11-28T08:00:00.000Z', total: 1, source: 'imported_locally',
        data: { clients: [{ client_gstin: client, total_invoices: 1, total_itc_at_risk: 100 }], trend: [], distribution: [] } });
    }
    const rows = req.query.type === 'detailed' ? [invoice] : rowList;
    res.json({ snapshot_at: '2026-11-28T08:00:00.000Z', total: rows.length, source: 'bigquery', data: { rows } });
  });
  mockApi.get('/reconciliation/review', (_, res) => res.json({ status: 'open', note: '', updated_at: null }));
  mockApi.get('/reconciliation/detail', (req, res) => res.json(
    req.query.reconciliation_id === qualityId ? qualityInvoice :
      req.query.reconciliation_id === duplicateId ? duplicateInvoice : invoice));
  mockApi.get('/close-periods', (req, res) => res.json({ can_manage: true, next_offset: null, clients: [client],
    data: req.query.filing_period === '2026-04' ? [] : [{
    id: 'period-a', client_gstin: client, filing_period: '2026-03', owner_user_id: 'associate',
    reviewer_user_id: 'partner', due_date: '2026-04-15', revision: 1,
    inputs: { coverage: 'missing', summary: null, blocker: 'Missing GSTR-2B statement' },
    case_count: 1, handoffs: [], cases: [{
      id: 'fixture-case', reconciliation_id: id, invoice_number: 'IN-1', status: 'open', blocker: 'Investigation open',
      owner_user_id: 'associate', itc_at_risk: null,
    }],
  }] }));
  mockApi.get('/close-members/:client', (_, res) => res.json([
    { user_id: 'associate', role: 'associate' }, { user_id: 'partner', role: 'ca' },
  ]));
  const signedPack = { version: 1, signer: 'partner', signed_at: '2026-04-01T00:00:00Z', digest: 'signed-fixture' };
  mockApi.get('/close-periods/:id/pack', (_, res) => res.json({ preview: null, can_sign: true, versions: [signedPack] }));
  mockApi.get('/close-periods/:id/pack/1', (_, res) => res.json({ ...signedPack, payload: { row_count: 1, rows: [invoice] } }));
  mockApi.get('/close-periods/:id/intake-requests', (_, res) => res.json({ data: [], can_manage: true }));
  mockApi.post('/close-periods/:id/gstr3b-check', express.json(), (req, res) => {
    assert.equal(req.body.note, '');
    assert.notEqual(req.body.portal.cgst, req.body.reported.cgst);
    res.status(422).json({ error: 'Record the reason for the difference before saving.' });
  });
  const quarantinedId = '11111111-1111-4111-8111-111111111111';
  mockApi.get('/import-exceptions', (_, res) => res.json({ next_offset: null, data: [{
    import_id: quarantinedId, client_gstin: client, filing_period: '2026-03', kind: 'gstr2b',
    status: 'quarantined', first_issue: 'Declared statement totals differ from the parsed rows.',
  }] }));
  mockApi.get('/imports/:id', (req, res) => res.json({ import_id: req.params.id, client_gstin: client,
    filing_period: '2026-03', kind: 'gstr2b', status: 'quarantined' }));
  mockApi.get('/cases', (req, res) => {
    if (req.query.reconciliation_id === duplicateId) return res.json({
      id: 'duplicate-fixture', reconciliation_id: duplicateId, owner_user_id: 'associate',
      can_sign_off: true, status: 'awaiting_ca_signoff', evidence_version: 2, signoffs: [],
      evidence: [{ version: 1, record: duplicateInvoice }, { version: 2, record: {
        ...invoice, invoice_id: 'remaining-register-row', gstr2b_id: 'matched-statement-row', mismatch_type: 'CLEAN_MATCH',
        case_resolution: 'duplicate_removed', canonical_reconciliation_id: id,
      } }],
    });
    if (req.query.reconciliation_id === qualityId) return res.json({
      id: 'quality-case', client_gstin: client, close_period_id: 'period-a', can_sign_off: true,
      status: 'open', evidence_version: 1, owner_user_id: 'fixture-ca', signoffs: [], outreach: null,
      evidence: [{ version: 1, record: qualityInvoice }],
      investigation: { evidence_version: 1, action: 'request_corrected_source', source: 'rules', trace: [],
        document_request: { kinds: ['pr'], filing_period: '2026-03' } },
    });
    return caseRecord ? res.json(caseRecord) : res.status(404).json({ code: 'CASE_NOT_FOUND' });
  });
  mockApi.post('/cases', (_, res) => {
    caseRecord = {
      id: 'fixture-case', owner_user_id: 'fixture-ca', status: 'open', can_sign_off: true, evidence_version: 1,
      evidence: [{ version: 1, record: { ...invoice, invoice_id: 'purchase-fixture' } }], signoffs: [],
      memory: { vendor_gstin: invoice.vendor_gstin, mismatch_type: invoice.mismatch_type,
        contact: { active: 1, revision: 1, value: 'vendor@example.test', approved_by: 'fixture-ca', source: 'Vendor master' },
        playbook: null },
    };
    res.status(201).json(caseRecord);
  });
  mockApi.post('/cases/:id/evidence', express.json(), (req, res) => {
    assert.equal(req.body.expected_version, 1);
    caseRecord.status = 'awaiting_ca_signoff';
    caseRecord.evidence_version = 2;
    caseRecord.evidence.push({ version: 2, record: { ...invoice, mismatch_type: 'CLEAN_MATCH',
      invoice_id: 'purchase-fixture', gstr2b_id: 'statement-fixture' } });
    res.json(caseRecord);
  });
  let investigationRequests = 0;
  mockApi.post('/cases/:id/investigate', (_req, res) => {
    investigationRequests++;
    caseRecord.investigation = {
      evidence_version: 1, action: 'request_statement', source: 'rules',
      document_request: { filing_period: '2026-03' },
      trace: [{ tool: 'inspect_statement', result: { covered: false } }],
    };
    if (investigationRequests === 2) {
      caseRecord.investigation.source = 'local-model'; // Predates trustworthy provenance.
    } else if (investigationRequests === 3) {
      Object.assign(caseRecord.investigation, {
        source: 'mixed', planner_provenance_version: 1, steps: [
          { step: 1, tool: 'inspect_statement', source: 'local-model', result: { covered: false } },
          { step: 2, tool: 'compare_invoice', source: 'rules', result: { matched_source_rows: false } },
        ],
      });
    }
    res.json(caseRecord);
  });
  mockApi.post('/cases/:id/sign-off', express.json(), (req, res) => {
    assert.equal(req.body.expected_version, 2);
    caseRecord.status = 'closed';
    caseRecord.signoffs.push({ evidence_version: 2, actor_user_id: 'fixture-ca', signed_at: '2026-12-04T08:00:00Z' });
    res.json(caseRecord);
  });
  mockApi.get('/communication/draft', (_, res) => res.json({ draft: 'दस्तावेज़ जाँचें', source: 'template' }));
  app.use(['/api/v1', '/api'], mockApi);
  app.use(express.static('dist'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || (process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({ width: 1440, height: 1000 });
  await page.setRequestInterception(true);
  page.on('request', request => request.url().startsWith('http://127.0.0.1:') ? request.continue() : request.abort());
  t.after(() => page.close().catch(() => {}));
  const cdp = await page.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  page.setDefaultTimeout(7000);
  const visible = async text => {
    try { await page.waitForFunction(value => document.body.innerText.toLowerCase().includes(value.toLowerCase()), {}, text); }
    catch (error) { throw new Error('Waiting for ' + text + ': ' + await page.evaluate(() => document.body.innerText.slice(-1500)), { cause: error }); }
  };
  async function button(text) {
    const handle = await page.waitForFunction(value => [...document.querySelectorAll('button')]
      .find(button => button.textContent.includes(value) && button.offsetWidth && !button.disabled), {}, text);
    await handle.asElement().click();
  }
  async function download(extension) {
    for (let step = 0; step < 100; step++) {
      const names = await fs.readdir(downloads);
      const chosen = names.find(name => name.endsWith(extension));
      if (chosen) return fs.readFile(path.join(downloads, chosen));
      await delay(100);
    }
    throw new Error('No ' + extension + ' download. ' + await page.evaluate(() => document.body.innerText.slice(-1600)));
  }

  await page.goto(url + '#/ledger');
  await visible('Sign in to FinAgent');
  await page.type('[type=password]', 'browser-test-token');
  await page.click('button[type=submit], form button');
  await visible('IN-25');
  for (const width of [320, 390, 768]) {
    await page.setViewport({ width, height: 844 });
    const layout = await page.$eval('.ws-ledger-table', table => {
      const wrap = table.parentElement;
      const row = table.tBodies[0].rows[0];
      const cells = [...row.cells].slice(-6);
      const bounds = cells.map(cell => cell.getBoundingClientRect());
      return {
        overflow: wrap.scrollWidth > wrap.clientWidth,
        visible: bounds.every(rect => rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth),
        labels: cells.slice(0, 3).map(cell => cell.querySelector('.ws-ledger-label').textContent),
        stacked: bounds[0].bottom <= bounds[1].top && bounds[1].bottom <= bounds[2].top,
        action: cells[5].querySelector('button').getBoundingClientRect().height,
      };
    });
    assert.equal(layout.overflow, false, width + 'px ledger overflow');
    assert.ok(layout.visible && layout.stacked, width + 'px financial record layout');
    assert.deepEqual(layout.labels, ['PR tax', '2B tax', 'ITC risk']);
    assert.ok(layout.action >= 44, width + 'px Audit target');
    if (width === 390) {
      const toggle = '.ws-ledger-filter-toggle';
      assert.equal(await page.$eval('#ledger-options', el => getComputedStyle(el).display), 'none');
      await page.click(toggle);
      assert.equal(await page.$eval(toggle, el => el.getAttribute('aria-expanded')), 'true');
      assert.equal(await page.$eval('#ledger-options', el => getComputedStyle(el).display), 'grid');
      await page.click(toggle);
    }
  }
  await page.setViewport({ width: 1440, height: 1000 });
  assert.equal(await page.evaluate(() => document.body.innerText.includes('IN-26')), false);
  await button('NEXT');
  await visible('IN-26');
  assert.deepEqual(requests.slice(0, 2).map(x => [x.limit, x.offset]), [[25, 0], [25, 25]]);
  await button('Export filtered CSV');
  const csv = await download('.csv');
  assert.ok(csv.toString().includes("\"'=CLIENT-ID\""));
  assert.ok(csv.toString().includes('हिन्दी कंपनी'));

  await page.$eval('#ledger-search', el => { el.focus(); });
  await page.type('#ledger-search', 'old');
  for (let step = 0; step < 100 && !requests.some(x => x.search === 'old'); step++) await delay(10);
  assert.ok(requests.some(x => x.search === 'old'));
  await page.focus('#ledger-search');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.type('#ledger-search', 'new');
  await visible('FRESH-NEW');
  await delay(750);
  assert.ok(oldRequestClosed);
  assert.equal(await page.evaluate(() => document.body.innerText.includes('STALE-OLD')), false);
  console.log('Browser ledger pages', JSON.stringify(requests.slice(0, 2).map(x => [x.limit, x.offset])), 'stale fetch canceled', oldRequestClosed);

  await page.evaluate(() => { location.hash = '#/mismatch'; });
  await visible('Case 1 of 1');
  await page.select('select', empty);
  await visible('Queue Clear');
  assert.equal(await page.$eval('select', select => select.value), empty);
  await page.select('select', '');
  await visible('Case 1 of 1');
  console.log('Browser review empty scope retains the client picker and resets to case 1');

  await page.evaluate(() => { location.hash = '#/invoice/' + 'e'.repeat(64); });
  await visible('IN-1');
  await page.reload();
  await visible('IN-1');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: () => new Promise((resolve, reject) => { window.releaseCopy = resolve; window.rejectCopy = reject; }),
    }, configurable: true });
  });
  await button('Open case');
  await visible('Original evidence');
  await page.waitForFunction(() => {
    const summary = [...document.querySelectorAll('summary')].find(item => item.textContent.includes('Firm memory for this client'));
    if (!summary) return false;
    summary.click();
    return true;
  });
  await visible('Vendor master');
  await button('Investigate case');
  await visible('Request the filing-period statement');
  await visible('Rule-based planner');
  await button('Investigate case');
  await visible('Local model label recorded before correction');
  assert.deepEqual(await page.$$eval('.case-provenance', nodes => nodes.map(node => node.textContent)),
    ['Local model label recorded before correction. Step provenance unverified.']);
  await button('Investigate case');
  await visible('Local model and rules');
  assert.deepEqual(await page.$$eval('.case-provenance', nodes => nodes.map(node => node.textContent)),
    ['Local model', 'Rule-based']);
  console.log('Chrome showed the legacy provenance note and rendered mixed investigation steps separately.');
  await button('Refresh evidence');
  await visible('Awaiting CA sign-off');
  await visible('statement-fixture');
  await button('Sign off and close');
  await visible('Version 2 signed by fixture-ca');
  console.log('Browser case opened, displayed source rows, and sent the displayed evidence version for CA sign-off.');
  await button('Draft Vendor Follow-Up');
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'दस्तावेज़ जाँचें');
  await button('Copy to Clipboard');
  assert.equal(await page.evaluate(() => document.body.innerText.toLowerCase().includes('copied!')), false);
  await page.waitForFunction(() => typeof window.rejectCopy === 'function');
  await page.evaluate(() => { window.rejectCopy(); window.rejectCopy = null; window.releaseCopy = null; });
  await visible('Could not copy the draft');
  await button('Copy to Clipboard');
  await page.waitForFunction(() => typeof window.releaseCopy === 'function');
  await page.evaluate(() => window.releaseCopy());
  await visible('Copied!');
  await page.goBack();
  await visible('Mismatch Detection & Review');
  console.log('Browser invoice hash survived reload and Back. Clipboard reported rejection, then success after resolution.');

  const settingsDialog = 'dialog[aria-labelledby="settings-title"]';
  assert.equal(await page.$(settingsDialog), null);
  const settings = await page.waitForSelector('button[aria-label="Settings"]');
  await settings.focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector(settingsDialog + '[open]');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Close settings');
  await page.keyboard.press('Tab');
  assert.ok(await page.evaluate(() => document.activeElement.closest('dialog') !== null));
  const saveButton = settingsDialog + ' button.df-button-primary';
  const buttonContrast = () => page.$eval(saveButton, button => {
    function luminance(color) {
      const values = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => value / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    }
    const style = getComputedStyle(button);
    const shades = [luminance(style.backgroundColor), luminance(style.color)];
    return (Math.max(...shades) + 0.05) / (Math.min(...shades) + 0.05);
  });
  const contrast = await buttonContrast();
  await page.hover(saveButton);
  const hoverContrast = await buttonContrast();
  assert.ok(contrast >= 4.5 && hoverContrast >= 4.5);
  await page.click(saveButton);
  await visible('Enter a preparer name before saving');
  await page.type('input[aria-label="Preparer name"]', 'Fixture preparer');
  await page.click(saveButton);
  await visible('Saved successfully');
  await button('Clients');
  await visible('Registered Client Entities (2)');
  assert.ok(await page.$eval(settingsDialog + ' tbody', table => table.textContent.includes('₹')));
  await page.type('#settings-client-gstin', 'ABC');
  await button('Register Client Entity');
  await visible('GSTIN must be exactly 15 characters');
  await page.keyboard.press('Escape');
  await page.waitForSelector(settingsDialog, { hidden: true });
  assert.equal(await page.evaluate(() => document.activeElement.title), 'Settings');
  assert.equal(await page.$eval('.df-preparer-name', el => el.textContent), 'Fixture preparer');
  console.log('Browser dialog closed on Escape, restored focus, and used contrast', contrast.toFixed(2), 'hover', hoverContrast.toFixed(2));

  await page.evaluate(() => { location.hash = '#/reports'; });
  await visible('Audit Report Builder');
  await page.select('#report-type', 'quality');
  await page.select('#report-client', empty);
  await visible('Data quality unavailable. PDF export is disabled.');
  assert.ok(await page.$eval('form button[type=submit]', button => button.disabled));
  await page.select('#report-client', client);
  await page.select('#report-type', 'detailed');
  await button('Generate PDF');
  const pdf = await download('.pdf');
  assert.ok(pdf.toString('binary').startsWith('%PDF-'));
  assert.ok(pdf.toString('binary').includes('/FontFile2'));
  if (process.env.DF_PDF_EVIDENCE_PATH) await fs.writeFile(process.env.DF_PDF_EVIDENCE_PATH, pdf);
  await page.select('main select', 'local');
  await visible('Reports & Analytics · Imported locally');
  await visible('1 classified invoices');
  console.log('Local reports source appeared with one classified invoice.');
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await visible('GST Reconciliation Console');
  const clientLabel = await page.$eval('main select', element => [...element.labels].map(label => label.textContent.trim()).join(' '));
  console.log('Dashboard Client accessible label:', JSON.stringify(clientLabel));
  assert.equal(clientLabel.replace(/:$/, ''), 'Client');
  const localTrend = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/v1/analytics/trend' && url.searchParams.get('source') === 'local' && response.ok();
  });
  await page.select('#dashboard-client', client);
  await page.select('.ws-dashboard-toolbar label select', 'local');
  await localTrend;
  await page.waitForFunction(() => document.querySelector('#dashboard-client').value === '');
  await page.select('.ws-dashboard-toolbar label select', 'bigquery');
  await page.evaluate(() => { location.hash = '#/risk'; });
  await visible('with exposure in 50 loaded records');
  const drilldown = await page.waitForSelector('button[data-invoice-drilldown]');
  await drilldown.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash.startsWith('#/invoice/'));
  console.log('Risk drilldown handled keyboard Enter.');
  reconciliationOutage = true;
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await visible('Fixture reconciliation outage');
  const falseEmpty = await page.evaluate(() => document.body.innerText.includes('No critical mismatches found.'));
  console.log('N06 on reconciliation 503, false critical empty:', falseEmpty);
  assert.equal(falseEmpty, false);
  await visible('Critical mismatches unavailable.');
  await page.evaluate(() => { location.hash = '#/risk'; });
  await visible('Invoice exposures unavailable.');
  assert.equal(await page.evaluate(() => document.body.innerText.includes('No high-exposure invoices found.')), false);
  await page.evaluate(() => { location.hash = '#/close'; });
  await visible('Missing GSTR-2B statement');
  const filterPanel = '[aria-label="Close period filters"]';
  const filteredClose = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/v1/close-periods' && url.searchParams.get('filing_period') === '2026-04' &&
      url.searchParams.get('offset') === '0' && response.ok();
  });
  await page.$eval(`${filterPanel} input[type="month"]`, input => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2026-04');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await filteredClose;
  await visible('No close periods match these filters.');
  assert.equal(await page.$('.ws-close-priorities'), null);
  await button('Clear filters');
  await visible('Missing GSTR-2B statement');
  await visible('Internal due date');
  await page.waitForFunction(() => [...document.querySelectorAll('.ws-period-facts dt')].some(label =>
    label.textContent === 'Period ITC at risk' && label.nextElementSibling?.textContent === 'unavailable'));
  await button('Edit assignment');
  await page.waitForFunction(() => document.querySelector('select[name="owner_user_id"]')?.value === 'associate');
  await button('Cancel');
  await button('Review close pack');
  await visible('Reconcile the latest register and statement');
  await visible('Version 1 signed by partner');
  await button('Download version 1');
  const savedPack = JSON.parse(await download('.json'));
  await button('Record cross-check');
  const crossCheck = 'section[aria-label="GSTR-3B cross-check"]';
  await page.select(crossCheck + ' select[name="return_status"]', 'draft');
  await page.type(crossCheck + ' input[name="source_reference"]', 'SYNTHETIC-CROSS-CHECK');
  for (const field of await page.$$(crossCheck + ' input[inputmode="decimal"]')) {
    await field.type((await field.evaluate(input => input.name)) === 'reported-cgst' ? '10' : '0');
  }
  await button('Save cross-check');
  await visible('Record the reason for the difference before saving.');
  await page.waitForFunction(selector => {
    const form = document.querySelector(selector);
    const reason = form.querySelector('textarea[name="note"]');
    const alert = document.getElementById(reason.getAttribute('aria-describedby'));
    return reason.getAttribute('aria-invalid') === 'true' && alert?.getAttribute('role') === 'alert' &&
      alert.textContent === 'Record the reason for the difference before saving.' &&
      alert.getClientRects().length > 0 && alert === document.activeElement;
  }, { timeout: 4000 }, crossCheck);
  assert.equal(savedPack.signer, 'partner');
  assert.equal(savedPack.payload.rows[0].invoice_number, 'IN-1');
  await page.click('a[href="#/invoice/' + id + '"]');
  await page.waitForFunction(() => location.hash.startsWith('#/invoice/'));
  console.log('Browser close board showed missing coverage, retained its assignment, and opened the invoice.');
  await page.evaluate(() => { location.hash = '#/close'; });
  await page.click('a[href="#/quarantine"]');
  await visible('Declared statement totals differ from the parsed rows.');
  await page.click('a[href="#/upload/' + client + '/' + quarantinedId + '"]');
  await visible('Quarantined. No rows from this import were used for reconciliation.');
  console.log('Chrome opened the quarantined receipt from the import exceptions queue.');
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await button('Expand List');
  const amountLink = await page.waitForSelector('a[href="#/invoice/' + qualityId + '"]');
  await amountLink.click();
  await visible('Missing invoice amounts');
  await visible('This record is excluded from ITC exposure.');
  await button('Open document requests');
  await page.waitForSelector('input[value="pr"]:checked');
  assert.equal(await page.$('input[value="gstr2b"]:checked'), null);
  assert.equal(await page.$('input[name="recipient"]'), null);
  console.log('Chrome routed the unknown amount from Data Quality to a preselected Purchase Register request.');
  await page.evaluate(duplicate => { location.hash = '#/invoice/' + duplicate; }, duplicateId);
  await visible('Internal duplicate review');
  await visible('extra-register-row');
  await visible('Duplicate removed. Remaining claim matches the statement.');
  const originalClaim = await page.waitForSelector('a[href="#/invoice/' + id + '"]');
  await originalClaim.click();
  await page.waitForFunction(reconciliation => location.hash === '#/invoice/' + reconciliation, {}, id);
  console.log('Chrome displayed archived duplicate evidence and navigated to the retained claim.');
  assert.doesNotMatch(await fs.readFile('src/shared/ErrorBoundary.jsx', 'utf8'), /className="ml-64 /);
  const menuSelector = 'button[aria-controls="workspace-navigation"]';
  for (const width of [820, 390]) {
    await page.setViewport({ width, height: 844 });
    const menu = await page.waitForSelector(menuSelector, { visible: true });
    assert.equal(await menu.evaluate(el => el.getAttribute('aria-expanded')), 'false');
    assert.equal(await page.$eval('#workspace-navigation button', button => {
      button.focus();
      return document.activeElement === button;
    }), false);
    await menu.focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#workspace-navigation[open]');
    assert.equal(await menu.evaluate(el => el.getAttribute('aria-expanded')), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Close navigation');
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid');
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.activeElement.closest('#workspace-navigation') !== null));
    await page.keyboard.press('Escape');
    await page.waitForFunction(selector => document.activeElement.matches(selector) &&
      document.activeElement.getAttribute('aria-expanded') === 'false', {}, menuSelector);
  }
  await page.keyboard.press('Enter');
  await page.waitForSelector('#workspace-navigation[open]');
  assert.equal(await page.$$eval('#workspace-navigation[open] button', buttons =>
    buttons.filter(item => item.textContent.trim() === 'Mismatch Review').length), 1);
  await button('Mismatch Review');
  await page.waitForFunction(() => location.hash === '#/mismatch');
  await page.waitForFunction(selector => document.activeElement.matches(selector), {}, menuSelector);
  console.log('Chrome drawer and focus restoration verified at tablet and mobile widths.');
  const { workspaceRoutes } = await import('../../src/shared/routes.mjs');
  for (const width of [320, 360, 390, 414, 768]) {
    await page.setViewport({ width, height: 844 });
    for (const { id: route, label } of workspaceRoutes) {
      const hash = '#/' + route + (route === 'invoice' ? '/' + id : '');
      await page.evaluate(value => { location.hash = value; }, hash);
      await page.waitForFunction(title => document.querySelector('.df-current-page')?.textContent === title, {}, label);
      const layoutIssues = await page.$eval('.df-topbar', toolbar => {
        const bounds = selector => toolbar.querySelector(selector).getBoundingClientRect();
        const controls = bounds('.df-topbar-controls');
        const brand = bounds('.df-brand');
        const actions = bounds('.df-topbar-actions');
        const context = bounds('.df-topbar-context');
        const preparer = bounds('.df-preparer');
        const hasBorder = selector => getComputedStyle(toolbar.querySelector(selector)).borderBlockEndWidth === '1px';
        return [
          ...(controls.left !== 0 || controls.right !== document.documentElement.clientWidth ||
            !hasBorder('.df-topbar-controls') || hasBorder('.df-topbar-inner') ? ['divider'] : []),
          ...(brand.right > actions.left || actions.right > controls.right ||
            Math.abs(brand.top + brand.bottom - actions.top - actions.bottom) > 1 ? ['controls'] : []),
          ...(context.right > preparer.left || context.top <= controls.bottom ||
            preparer.top <= controls.bottom || preparer.right > controls.right ? ['details'] : []),
          ...(document.documentElement.scrollWidth > document.documentElement.clientWidth ? ['overflow'] : []),
        ];
      });
      assert.deepEqual(layoutIssues, [], width + 'px ' + label);
    }
  }
  await page.setViewport({ width: 390, height: 844 });
  for (const route of ['dashboard', 'close', 'quarantine', 'risk', 'ledger', 'mismatch', 'vendor', 'upload', 'reports', 'invoice/' + id]) {
    await page.evaluate(r => { location.hash = '#/' + r; }, route);
    await delay(250);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('main');
      return {
        route: location.hash,
        doc: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        main: main ? main.scrollWidth > main.clientWidth : false,
        docW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
        mainSW: main?.scrollWidth, mainCW: main?.clientWidth,
      };
    });
    assert.equal(overflow.doc, false, JSON.stringify(overflow));
    assert.equal(overflow.main, false, JSON.stringify(overflow));
  }
  await page.setViewport({ width: 1280, height: 900 });
  console.log('Chrome 390px mobile viewport passed with zero horizontal overflow across all main routes.');
  vendorsDelayed = true;
  await page.evaluate(() => { location.hash = '#/vendor'; });
  const skeleton = await page.waitForSelector('.df-skeleton', { visible: true });
  assert.equal(await skeleton.evaluate(el => getComputedStyle(el).animationName), 'df-skeleton-pulse');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  assert.equal(await skeleton.evaluate(el => getComputedStyle(el).animationName), 'none');
  await visible('No suppliers found matching the criteria.');
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await page.waitForSelector('#dashboard-client');
  vendorsDelayed = false;
  vendors = { invalid: true };
  await page.evaluate(() => { location.hash = '#/vendor'; });
  await visible('This page couldn’t load');
  vendors = [];
  await button('Retry');
  await visible('Vendor Compliance Registry');
  await page.waitForFunction(() => !document.querySelector('.df-recovery'));
  clientsUnavailable = true;
  await page.reload();
  await visible('Live data unavailable. Fixture clients unavailable.');
  assert.equal(await page.$eval('.df-topbar .df-status', el => el.textContent), 'Data unavailable');
  assert.deepEqual(errors, []);
  await page.goto(url + '?client=fixture#/intake/' + 'x'.repeat(43));
  await visible('Submit GST documents');
  await visible('Received · Receipt fixture-receipt');
  assert.equal(await page.evaluate(() => document.body.innerText.includes('Sign in to FinAgent')), false);
  console.log('Chrome client upload page rendered the scoped receipt without a firm session.');
  console.log('Browser Chrome downloads:', csv.length, 'CSV bytes,', pdf.length, 'PDF bytes and embedded font');
});

test('F-048 demo mode skips unavailable endpoints with calm states and zero console errors on every demo route', { timeout: 45000 }, async t => {
  const { token, user, demoClients } = require('../access-fixtures.cjs');
  const { createApp } = require('../../server/app');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-demo-browser-'));
  const prior = {
    DEMO_MODE: process.env.DEMO_MODE,
    VERCEL: process.env.VERCEL,
    DECISIONFORGE_SERVE_WEB: process.env.DECISIONFORGE_SERVE_WEB,
    DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
    DECISIONFORGE_IMPORT_DIR: process.env.DECISIONFORGE_IMPORT_DIR,
    DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR,
    DECISIONFORGE_REVIEW_DIR: process.env.DECISIONFORGE_REVIEW_DIR,
    ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
  };
  process.env.DEMO_MODE = 'true';
  delete process.env.VERCEL;
  process.env.DECISIONFORGE_SERVE_WEB = 'true';
  process.env.DECISIONFORGE_DATA_DIR = dir;
  process.env.DECISIONFORGE_IMPORT_DIR = path.join(dir, 'imports');
  process.env.DECISIONFORGE_CASE_DIR = path.join(dir, 'cases');
  process.env.DECISIONFORGE_REVIEW_DIR = path.join(dir, 'reviews');
  process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'demo-firm', demoClients)]);

  const app = createApp({ dataDir: dir });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    app.locals.close?.();
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || (process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close().catch(() => {}));
  await page.setViewport({ width: 1280, height: 900 });
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.setRequestInterception(true);
  page.on('request', request => {
    const reqUrl = request.url();
    if (reqUrl.startsWith(origin)) return request.continue();
    if (reqUrl.startsWith('https://fonts.googleapis.com/')) {
      return request.respond({ status: 200, contentType: 'text/css', body: '' });
    }
    return request.abort();
  });

  const consoleErrors = [];
  const pageErrors = [];
  const badResponses = [];
  const requestedPaths = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', res => {
    const pathname = new URL(res.url()).pathname;
    if (pathname.startsWith('/api/')) requestedPaths.push(`${res.status()} ${pathname}`);
    if (res.status() >= 400) badResponses.push(`${res.status()} ${pathname}`);
  });

  const recon = await fetch(origin + '/api/reconciliation?limit=1', {
    headers: { Authorization: 'Bearer ' + token },
  }).then(r => r.json());
  const demoId = recon.data[0].reconciliation_id;

  const visible = async text => {
    try {
      await page.waitForFunction(value =>
        document.body.innerText.toLowerCase().includes(value.toLowerCase()), { timeout: 7000 }, text);
    } catch (error) {
      throw new Error('Waiting for ' + text + ' at ' + await page.evaluate(() => location.hash) + ': ' +
        await page.evaluate(() => document.body.innerText.slice(-1500)), { cause: error });
    }
  };

  await page.goto(origin + '/#/dashboard');
  await visible('Sign in to FinAgent');
  await page.type('[type=password]', token);
  await page.click('button[type=submit], form button');
  await visible('DEMO DATA');

  const routes = [
    ['dashboard', 'GST Reconciliation Console'],
    ['close', 'Firm close board is not available in demo mode'],
    ['quarantine', 'Import exceptions are not available in demo mode'],
    ['risk', 'High Risk'],
    ['ledger', 'Reconciliation Ledger'],
    ['mismatch', 'Review status saving is not available in demo mode'],
    ['vendor', 'Vendor Compliance Registry'],
    ['upload', 'Imports are disabled'],
    ['reports', 'Reports'],
    ['invoice/' + demoId, recon.data[0].invoice_number],
  ];

  for (const [route, marker] of routes) {
    await page.evaluate(r => { location.hash = '#/' + r; }, route);
    await visible(marker);
    await delay(150);
  }

  assert.deepEqual(badResponses, [], `Unexpected HTTP >= 400 responses: ${badResponses.join(', ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  assert.equal(requestedPaths.some(p => p.includes('/api/v1/close-periods')), false);
  assert.equal(requestedPaths.some(p => p.includes('/api/v1/import-exceptions')), false);
  assert.equal(requestedPaths.some(p => p.includes('/api/v1/reconciliation/review')), false);
  console.log('Demo browser F-048 passed across all routes with zero console errors.');
});

test('Phase B open mode without BigQuery seeds real data on every screen with zero console errors and zero 4xx/5xx', { timeout: 60000 }, async t => {
  const { createApp } = require('../../server/app');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-open-seeded-browser-'));
  const prior = {
    AUTH_MODE: process.env.AUTH_MODE,
    ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
    DEMO_MODE: process.env.DEMO_MODE,
    VERCEL: process.env.VERCEL,
    BIGQUERY_PROJECT_ID: process.env.BIGQUERY_PROJECT_ID,
    BIGQUERY_CREDENTIALS: process.env.BIGQUERY_CREDENTIALS,
    DECISIONFORGE_SERVE_WEB: process.env.DECISIONFORGE_SERVE_WEB,
    DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
    DECISIONFORGE_IMPORT_DIR: process.env.DECISIONFORGE_IMPORT_DIR,
    DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR,
    DECISIONFORGE_REVIEW_DIR: process.env.DECISIONFORGE_REVIEW_DIR,
    DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
  };
  Object.assign(process.env, {
    AUTH_MODE: 'open',
    ACCESS_USERS_JSON: '',
    DEMO_MODE: 'false',
    VERCEL: '',
    BIGQUERY_PROJECT_ID: '',
    BIGQUERY_CREDENTIALS: '',
    DECISIONFORGE_SERVE_WEB: 'true',
    DECISIONFORGE_DATA_DIR: dir,
    DECISIONFORGE_IMPORT_DIR: path.join(dir, 'imports'),
    DECISIONFORGE_CASE_DIR: path.join(dir, 'cases'),
    DECISIONFORGE_REVIEW_DIR: path.join(dir, 'reviews'),
    DECISIONFORGE_TENANT: 'public-demo',
  });

  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    app.locals.close?.();
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || (process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close().catch(() => {}));
  await page.setViewport({ width: 1280, height: 900 });
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.setRequestInterception(true);
  page.on('request', request => {
    const reqUrl = request.url();
    if (reqUrl.startsWith(origin)) return request.continue();
    if (reqUrl.startsWith('https://fonts.googleapis.com/')) {
      return request.respond({ status: 200, contentType: 'text/css', body: '' });
    }
    return request.abort();
  });

  const consoleErrors = [];
  const pageErrors = [];
  const badResponses = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', res => {
    if (res.status() >= 400) badResponses.push(`${res.status()} ${new URL(res.url()).pathname}`);
  });

  const visible = async text => {
    try {
      await page.waitForFunction(value =>
        document.body.innerText.toLowerCase().includes(value.toLowerCase()), { timeout: 12000 }, text);
    } catch (error) {
      throw new Error('Waiting for ' + text + ' at ' + await page.evaluate(() => location.hash) + ': ' +
        await page.evaluate(() => document.body.innerText.slice(-1500)), { cause: error });
    }
  };

  await page.goto(origin + '/#/dashboard');
  await visible('Public demo. Synthetic data only. Do not upload real client records.');
  await visible('GST Reconciliation Console');
  await visible('All Clients (22)');
  await visible('No GSTR-2B record');
  await page.waitForSelector('.ws-unfiled');
  await page.waitForSelector('.ws-dashboard .recharts-surface');
  assert.ok(!(await page.$eval('#overview-trend', element => element.closest('section').querySelector('svg').textContent)).includes('No GSTR-2B record'));
  assert.deepEqual(await page.$eval('.ws-dashboard-toolbar label select', select => Array.from(select.options, option => option.value)), ['local']);

  // Risk Analysis
  await page.evaluate(() => { location.hash = '#/risk'; });
  await visible('Ranked Client ITC Exposure');
  await page.waitForFunction(() => document.querySelectorAll('table tbody tr').length >= 10);

  // Reconciliation Ledger — BigQuery option hidden, defaulted to local, real seeded rows
  await page.evaluate(() => { location.hash = '#/ledger'; });
  await visible('GST Reconciliation Ledger');
  await page.waitForFunction(() => document.querySelectorAll('table tbody tr').length >= 10);
  const ledgerSourceOptions = await page.$$eval('select option', opts =>
    opts.map(opt => opt.value).filter(v => v === 'bigquery' || v === 'local'));
  assert.deepEqual(ledgerSourceOptions, ['local']);

  // Mismatch Review
  await page.evaluate(() => { location.hash = '#/mismatch'; });
  await visible('Mismatch Detection & Review');
  await visible('Case 1 of');

  // Vendor Management
  await page.evaluate(() => { location.hash = '#/vendor'; });
  await visible('Vendor Compliance Registry');
  await page.waitForFunction(() => document.querySelectorAll('table tbody tr').length >= 10);

  // Reports & Analytics — BigQuery option hidden, defaulted to local
  await page.evaluate(() => { location.hash = '#/reports'; });
  await visible('Reports & Analytics · Imported locally');
  const reportsSourceOptions = await page.$$eval('select option', opts =>
    opts.map(opt => opt.value).filter(v => v === 'bigquery' || v === 'local'));
  assert.deepEqual(reportsSourceOptions, ['local']);

  // Firm Close Board — 3 scripted agent scenarios present
  await page.evaluate(() => { location.hash = '#/close'; });
  await visible('Missing GSTR-2B statement');
  await visible('Internal preparer review');
  await visible('Vendor follow-up needs approval');

  // Quarantine — real exception row present
  await page.evaluate(() => { location.hash = '#/quarantine'; });
  await visible('Statement header lacked recipient GSTIN');

  // Upload screen
  await page.evaluate(() => { location.hash = '#/upload'; });
  await visible('Import Purchase Register or GSTR-2B');
  await visible('up to 1 MiB');

  // Open an existing close-board invoice case cleanly
  const board = await (await fetch(origin + '/api/close-periods')).json();
  const targetCase = board.data.flatMap(p => p.cases).find(c => c.blocker === 'Vendor follow-up needs approval');
  assert.ok(targetCase);
  await page.evaluate(id => { location.hash = '#/invoice/' + id; }, targetCase.reconciliation_id);
  await visible('Prepare vendor outreach for approval');

  // Reset from the redesigned shell and verify the seeded dashboard returns.
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await visible('All Clients (22)');
  const reset = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/v1/demo/reset' && response.request().method() === 'POST');
  const reloaded = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
  await page.locator('[aria-label="Open demo banner"] button').click();
  assert.equal((await reset).status(), 200);
  await reloaded;
  await visible('Public demo. Synthetic data only. Do not upload real client records.');
  await visible('All Clients (22)');
  assert.equal(await page.$('input[type=password]'), null);

  assert.deepEqual(badResponses, [], `Unexpected HTTP >= 400 responses: ${badResponses.join(', ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log('Phase B Chrome browser verified real seeded rows on every screen with zero errors or 4xx/5xx.');
});

test('Push-to-talk mocked microphone UI flow: R1 named office auth, R3 late permission/cancel/nav, R5 hidden when unavailable or Electron', { timeout: 60000 }, async t => {
  const { createApp } = require('../../server/app');
  const { createSpeechService } = require('../../server/services/speech/stt-service');
  const { officeDatabasePath, provisionOfficeUser } = require('../../server/auth/providers/office');
  const prevEnv = { ...process.env };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ptt-browser-'));
  const tenant = 'ptt-office';
  const client = '29AAAAA0000A1Z5';
  const token = provisionOfficeUser(officeDatabasePath(dir), { tenant, userId: 'ptt-ca', role: 'ca', admin: true, clients: [client] });
  process.env = {
    ...Object.fromEntries(Object.entries(prevEnv).filter(([k]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(k))),
    AUTH_MODE: 'office',
    DEMO_MODE: 'false',
    DECISIONFORGE_TENANT: tenant,
    DECISIONFORGE_SERVE_WEB: 'true',
    DECISIONFORGE_DATA_DIR: dir,
  };
  let speechCalls = 0;
  let actionCalls = 0;
  let speechReady = true;
  const app = createApp({
    speechService: {
      getStatus: async () => ({
        enabled: speechReady,
        ready: speechReady,
        reason: speechReady ? null : 'disabled',
        model_configured: true,
        model_dir_present: true,
        model_files_valid: true,
        python_dependency_available: true,
        inflight: 0,
        queued: 0,
        max_concurrent: 2,
        max_queue: 2,
        max_bytes: 4 * 1024 * 1024,
        max_duration_seconds: 60,
        supported_languages: ['auto', 'en', 'hi'],
        offline_flags_enforced: true,
        native_egress_verified: false,
        draft_only: true,
        storage_policy: 'memory',
      }),
      transcribe: createSpeechService({
        runTranscriber: async ({ language }) => {
          speechCalls++;
          return { text: 'Please share GSTR-2B copy.', language, duration_seconds: 1.4 };
        },
      }).transcribe,
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    app.locals.close();
    process.env = prevEnv;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  // Seed one local reconciliation row via API so #/invoice/:id loads cleanly in office mode.
  const origin = 'http://127.0.0.1:' + server.address().port;
  const authHeaders = { Authorization: `Bearer ${token}` };
  await fetch(origin + '/api/v1/clients', {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_gstin: client, client_name: 'PTT Test Client' }),
  });
  const prForm = new FormData();
  prForm.append('file', new Blob(['Invoice number,Vendor GSTIN,Vendor name,Invoice date,Taxable value,CGST,SGST,IGST\nINV-PTT-1,27BBBBB1111B1Z4,Beta Supply,2026-03-05,1000,90,90,0\n'], { type: 'text/csv' }), 'pr.csv');
  const prStaged = await (await fetch(`${origin}/api/v1/purchase-register/upload?client_gstin=${client}`, { method: 'POST', headers: authHeaders, body: prForm })).json();
  const prImportId = prStaged.id || prStaged.import_id;
  const prIngest = await (await fetch(`${origin}/api/v1/purchase-register/ingest`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_gstin: client,
      import_id: prImportId,
      filing_period: '2026-03',
      mapping: {
        invoice_number: 'Invoice number',
        vendor_gstin: 'Vendor GSTIN',
        vendor_name: 'Vendor name',
        invoice_date: 'Invoice date',
        taxable_value: 'Taxable value',
        cgst: 'CGST',
        sgst: 'SGST',
        igst: 'IGST',
      },
    }),
  })).json();
  for (let i = 0; i < 40; i++) {
    const st = await (await fetch(`${origin}/api/v1/imports/${prImportId}?client_gstin=${client}`, { headers: authHeaders })).json();
    if (st.status === 'committed' || st.status === 'awaiting_counterpart') break;
    await delay(50);
  }
  const g2bForm = new FormData();
  g2bForm.append('file', new Blob([JSON.stringify({
    gstin: client,
    fp: '032026',
    b2b: [{
      ctin: '27BBBBB1111B1Z4',
      inv: [{ inum: 'INV-PTT-1', idt: '2026-03-05', txval: 1000, itc_available: 180 }],
    }],
  })], { type: 'application/json' }), 'g2b.json');
  const g2bStaged = await (await fetch(`${origin}/api/v1/gstr2b/upload?client_gstin=${client}`, { method: 'POST', headers: authHeaders, body: g2bForm })).json();
  const g2bImportId = g2bStaged.id || g2bStaged.import_id;
  await fetch(`${origin}/api/v1/purchase-register/ingest`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_gstin: client, import_id: g2bImportId, filing_period: '2026-03' }),
  });
  for (let i = 0; i < 40; i++) {
    const st = await (await fetch(`${origin}/api/v1/imports/${g2bImportId}?client_gstin=${client}`, { headers: authHeaders })).json();
    if (st.status === 'committed') break;
    await delay(50);
  }
  const recList = await (await fetch(`${origin}/api/v1/reconciliation?client_gstin=${client}&source=local`, { headers: authHeaders })).json();
  const targetId = recList.data[0].reconciliation_id;

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || (process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close().catch(() => {}));

  await page.evaluateOnNewDocument(tok => {
    sessionStorage.setItem('decisionforge_session_token', tok);
    window.__micMode = 'deny'; // 'deny' | 'delay' | 'allow'
    window.__pendingMic = null;
    window.__stoppedTracks = 0;
    window.__recorderStarts = 0;
    window.__deferRecorderStop = false;
    window.__deliverOldRecorder = null;
    function makeWavBytes() {
      const dataSize = 3200;
      const buf = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buf);
      const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + dataSize, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, 16000, true);
      view.setUint32(28, 32000, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, dataSize, true);
      return new Blob([buf], { type: 'audio/wav' });
    }
    const fakeStream = () => ({ getTracks: () => [{ stop: () => { window.__stoppedTracks++; } }] });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => {
          if (window.__micMode === 'deny') {
            const err = new Error('Permission denied');
            err.name = 'NotAllowedError';
            return Promise.reject(err);
          }
          if (window.__micMode === 'delay') {
            return new Promise(resolve => { window.__pendingMic = () => resolve(fakeStream()); });
          }
          return Promise.resolve(fakeStream());
        },
      },
    });
    window.MediaRecorder = class MockMediaRecorder {
      constructor() {
        this.state = 'inactive';
        this.mimeType = 'audio/wav';
        this.ondataavailable = null;
        this.onstop = null;
      }
      start() {
        window.__recorderStarts++;
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        const dispatch = () => {
          this.ondataavailable?.({ data: makeWavBytes() });
          this.onstop?.();
        };
        if (window.__deferRecorderStop) {
          window.__deliverOldRecorder = () => { dispatch(); this.onerror?.(); };
        } else {
          dispatch();
        }
      }
    };
  }, token);

  let failSpeechStatus = false;
  await page.setRequestInterception(true);
  page.on('request', request => {
    const reqUrl = request.url();
    if (failSpeechStatus && new URL(reqUrl).pathname === '/api/v1/speech/status') {
      return request.respond({ status: 503, contentType: 'application/json', body: '{"error":"fixture outage"}' });
    }
    if (reqUrl.includes('/sign-off') || reqUrl.includes('/approve') || reqUrl.includes('/outreach')) actionCalls++;
    if (reqUrl.startsWith(origin) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) return request.continue();
    if (reqUrl.startsWith('https://fonts.googleapis.com/')) return request.respond({ status: 200, contentType: 'text/css', body: '' });
    return request.abort();
  });

  const visible = async text => {
    try {
      await page.waitForFunction(value =>
        document.body.innerText.toLowerCase().includes(value.toLowerCase()), { timeout: 12000 }, text);
    } catch (error) {
      throw new Error('Waiting for ' + text + ' at ' + await page.evaluate(() => location.hash) + ': ' +
        await page.evaluate(() => document.body.innerText.slice(-1500)), { cause: error });
    }
  };

  // R5a: Eligible sessions explain unavailability and can retry a failed request.
  speechReady = false;
  await page.goto(origin + '/#/invoice/' + targetId);
  await visible('Communication Drafting Center');
  await page.locator('button::-p-text(Draft Client Explanation)').click();
  await page.waitForSelector('textarea[aria-label="Editable communication draft"]');
  assert.equal(await page.$('[aria-label="Local voice dictation"]'), null);

  await visible('disabled');
  await visible('Retry dictation status');
  failSpeechStatus = true;
  await page.locator('button::-p-text(Retry dictation status)').click();
  await visible('Could not check whether local dictation is available.');
  assert.equal(await page.$('[aria-label="Local voice dictation"]'), null);
  failSpeechStatus = false;
  speechReady = true;
  await page.locator('button::-p-text(Retry dictation status)').click();
  await visible('Push to talk');
  console.log('Speech status explained not-ready and HTTP 503, then retry recovered.');

  // R5b: Hidden in Electron desktop shell even when speechReady is true.
  const elecPage = await browser.newPage();
  t.after(() => elecPage.close().catch(() => {}));
  await elecPage.setUserAgent('Mozilla/5.0 Electron/31.0.0 FinAgent/1.0');
  let electronSpeechRequests = 0;
  elecPage.on('request', request => {
    if (new URL(request.url()).pathname === '/api/v1/speech/status') electronSpeechRequests++;
  });
  await elecPage.evaluateOnNewDocument(tok => sessionStorage.setItem('decisionforge_session_token', tok), token);
  await elecPage.goto(origin + '/#/invoice/' + targetId);
  await elecPage.waitForFunction(() => document.body.innerText.includes('Communication Drafting Center'));
  await elecPage.locator('button::-p-text(Draft Client Explanation)').click();
  await elecPage.waitForSelector('textarea[aria-label="Editable communication draft"]');
  assert.equal(await elecPage.$('[aria-label="Local voice dictation"]'), null);
  assert.equal(electronSpeechRequests, 0);
  await elecPage.close();
  for (const restricted of ['open', 'demo']) {
    const restrictedPage = await browser.newPage();
    try {
      let speechRequests = 0;
      await restrictedPage.evaluateOnNewDocument(tok => sessionStorage.setItem('decisionforge_session_token', tok), token);
      await restrictedPage.setRequestInterception(true);
      restrictedPage.on('request', async request => {
        const url = new URL(request.url());
        if (url.pathname === '/api/v1/speech/status') speechRequests++;
        if (url.pathname === '/api/v1/session') {
          const response = await fetch(origin + '/api/v1/session', { headers: authHeaders });
          const session = await response.json();
          if (restricted === 'open') session.mode = 'open';
          else session.demo_mode = true;
          return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(session) });
        }
        if (url.origin !== origin) return request.abort();
        if (url.pathname.startsWith('/api/')) {
          return request.continue({ headers: { ...request.headers(), ...authHeaders } });
        }
        return request.continue();
      });
      await restrictedPage.goto(origin + '/#/invoice/' + targetId);
      await restrictedPage.locator('button::-p-text(Draft Client Explanation)').click();
      await restrictedPage.waitForSelector('textarea[aria-label="Editable communication draft"]');
      assert.equal(await restrictedPage.$('[aria-label="Local voice dictation"]'), null);
      assert.equal(await restrictedPage.evaluate(() => document.body.innerText.includes('Retry dictation status')), false);
      assert.equal(speechRequests, 0);
    } finally {
      await restrictedPage.close();
    }
  }
  console.log('Open, demo and Electron views issued zero speech status requests.');
  await page.bringToFront();

  // Reload browser page with speechReady=true and verify full PTT + R3 flows.
  await page.goto(origin + '/#/dashboard');
  await visible('GST Reconciliation Console');
  await page.evaluate(id => { location.hash = '#/invoice/' + id; }, targetId);
  await visible('Communication Drafting Center');
  await page.locator('button::-p-text(Draft Client Explanation)').click();
  await visible('Push to talk');

  // 1. Permission denied shows clear error.
  await page.locator('button::-p-text(Push to talk)').click();
  await visible('Microphone permission was denied');
  assert.equal(speechCalls, 0);

  // 2. R3: Delayed permission resolved AFTER Cancel stops late stream and never starts MediaRecorder.
  await page.evaluate(() => { window.__micMode = 'delay'; });
  await page.locator('button::-p-text(Push to talk)').click();
  await visible('Waiting for microphone…');
  await page.locator('button::-p-text(Cancel)').click();
  await visible('Push to talk');
  await page.evaluate(() => window.__pendingMic?.());
  await delay(50);
  assert.equal(await page.evaluate(() => window.__stoppedTracks), 1);
  assert.equal(await page.evaluate(() => window.__recorderStarts), 0);

  // 3. R3: Delayed permission resolved AFTER navigation/unmount stops late stream and never starts MediaRecorder.
  await page.locator('button::-p-text(Push to talk)').click();
  await visible('Waiting for microphone…');
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await visible('GST Reconciliation Console');
  await page.evaluate(() => window.__pendingMic?.());
  await delay(50);
  assert.equal(await page.evaluate(() => window.__stoppedTracks), 2);
  assert.equal(await page.evaluate(() => window.__recorderStarts), 0);

  // 4. Retry on invoice page: cancel once while recording, then record, transcribe, edit, and insert into draft.
  await page.evaluate(id => { location.hash = '#/invoice/' + id; }, targetId);
  await visible('Communication Drafting Center');
  await page.locator('button::-p-text(Draft Client Explanation)').click();
  await visible('Push to talk');
  await page.evaluate(() => { window.__micMode = 'allow'; window.__deferRecorderStop = true; });
  await page.locator('button::-p-text(Push to talk)').click();
  await visible('Recording…');
  await page.locator('button::-p-text(Cancel)').click();
  await visible('Push to talk');
  assert.equal(speechCalls, 0);

  await page.locator('button::-p-text(Push to talk)').click();
  await visible('Stop & transcribe');
  const stopsBeforeOldEvents = await page.evaluate(() => window.__stoppedTracks);
  await page.evaluate(() => {
    window.__deferRecorderStop = false;
    window.__deliverOldRecorder();
  });
  assert.equal(await page.evaluate(() => window.__stoppedTracks), stopsBeforeOldEvents);
  await visible('Recording…');
  assert.equal(speechCalls, 0);
  await page.locator('button::-p-text(Stop & transcribe)').click();
  await visible('Editable transcript draft');
  assert.equal(speechCalls, 1);
  console.log('Delayed stop, data and error from the canceled recorder left the retry live and it transcribed.');

  await page.type('textarea[aria-label="Voice transcript draft"]', ' Thank you.');
  await page.locator('button::-p-text(Insert into draft)').click();
  const draftValue = await page.$eval('textarea[aria-label="Editable communication draft"]', el => el.value);
  assert.ok(draftValue.includes('Please share GSTR-2B copy.'));
  assert.ok(draftValue.includes('Thank you.'));
  assert.equal(actionCalls, 0);
});

test('real Chrome MediaRecorder produces a WebM with media blocks', { timeout: 30000 }, async t => {
  const { validateAudioFile } = require('../../server/services/speech/stt-service');
  const app = express();
  app.get('/', (_req, res) => res.send('<title>Synthetic recorder</title>'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || (process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox', '--disable-setuid-sandbox'],
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  const recording = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    try {
      const recorder = new MediaRecorder(stream);
      const chunks = [];
      const complete = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.ondataavailable = ({ data }) => chunks.push(data);
      recorder.start();
      await new Promise(resolve => setTimeout(resolve, 850));
      recorder.stop();
      await complete;
      return { mime: recorder.mimeType || chunks[0]?.type, bytes: Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())) };
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  });
  assert.match(recording.mime, /^audio\/webm/);
  assert.equal(validateAudioFile({
    buffer: Buffer.from(recording.bytes), originalname: 'chrome.webm', mimetype: recording.mime,
  }), '.webm');
  console.log('Real Chrome MediaRecorder emitted validated ' + recording.mime + ' with ' + recording.bytes.length + ' bytes.');
});
