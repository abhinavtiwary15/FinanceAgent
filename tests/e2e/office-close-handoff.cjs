const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const client = '29AAAAA0000A1Z5';
const vendor = '07AAAAA0000A1Z5';
const period = '2026-03';
const mapping = {
  invoice_number: 'Invoice', vendor_gstin: 'Vendor', taxable_value: 'Taxable', invoice_date: 'Date', total_itc_claimed: 'ITC',
};

async function request(page, endpoint, expected = 200, options = {}) {
  const result = await page.evaluate(async ({ endpoint, options }) => {
    const headers = { Authorization: 'Bearer ' + sessionStorage.getItem('decisionforge_session_token') };
    let body;
    if (options.file) {
      body = new FormData();
      body.append('file', new Blob([options.file.text], { type: options.file.mime }), options.file.name);
    }
    if (options.json) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.json);
    }
    const response = await fetch('/api/v1' + endpoint, { method: body ? 'POST' : 'GET', headers, body });
    return { status: response.status, value: await response.json() };
  }, { endpoint, options });
  assert.equal(result.status, expected, endpoint + ' returned ' + result.status + ': ' + (result.value.error || ''));
  return result.value;
}

async function ingest(page, kind, text) {
  const register = kind === 'pr';
  const tally = register && text.startsWith('<');
  const stage = await request(page, '/' + (register ? 'purchase-register' : 'gstr2b') + '/upload?client_gstin=' + client, 201,
    { file: { text, mime: tally ? 'application/xml' : register ? 'text/csv' : 'application/json',
      name: tally ? 'register.xml' : register ? 'register.csv' : 'statement.json' } });
  if (tally) {
    assert.equal(stage.tally_source.company_gstin, client);
    assert.equal(stage.tally_source.accepted, 22);
    assert.equal(stage.tally_source.totals.igst, '3960.00');
  }
  return request(page, '/purchase-register/ingest', 202, {
    json: { client_gstin: client, import_id: stage.import_id, filing_period: period, ...(register && !tally && { mapping }) },
  });
}

async function results(page, importId) {
  const endpoint = '/imports/' + importId;
  const scope = '?client_gstin=' + client;
  for (let attempt = 0; attempt < 80; attempt++) {
    const job = await request(page, endpoint + scope);
    if (job.status === 'completed') return request(page, endpoint + '/results' + scope);
    assert.notEqual(job.status, 'failed', job.reconciliation_error);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Office reconciliation did not complete in time.');
}

function statement(corrected, unsupported = false) {
  const names = corrected ? ['STATEMENT-ONLY', 'TARGET'] : ['STATEMENT-ONLY'];
  return JSON.stringify({ gstin: client, fp: '032026', b2b: [{
    ctin: vendor, inv: names.map(inum => ({ inum, idt: '2026-03-10', txval: 1000, itc_available: 180 })),
  }], ...(unsupported && { cdnr: [{ ctin: vendor, nt: [{ ntnum: 'CREDIT-FIXTURE' }] }] }) });
}

function tallyRegister(invoiceNames) {
  const vouchers = invoiceNames.map((invoice, index) => `<VOUCHER VCHTYPE="Purchase">
    <GUID>26cc5321-772c-43f1-9bdc-a52dd80d18ad-${index.toString(16).padStart(8, '0')}</GUID>
    <CMPGSTIN>${client}</CMPGSTIN><PARTYGSTIN>${vendor}</PARTYGSTIN><REFERENCE>${invoice}</REFERENCE>
    <REFERENCEDATE>20260310</REFERENCEDATE><DATE>20260312</DATE>
    <LEDGERENTRIES.LIST><LEDGERNAME>Fixture Supplier</LEDGERNAME><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>1180</AMOUNT></LEDGERENTRIES.LIST>
    <LEDGERENTRIES.LIST><LEDGERNAME>Purchase</LEDGERNAME><ASSESSABLEVALUE>1000</ASSESSABLEVALUE><AMOUNT>-1000</AMOUNT></LEDGERENTRIES.LIST>
    <LEDGERENTRIES.LIST><LEDGERNAME>Input IGST</LEDGERNAME><AMOUNT>-180</AMOUNT></LEDGERENTRIES.LIST>
  </VOUCHER>`);
  return '<ENVELOPE><BODY><DATA><TALLYMESSAGE>' + vouchers.join('') + '</TALLYMESSAGE></DATA></BODY></ENVELOPE>';
}

async function exerciseHandoff(preparer, reviewer) {
  assert.equal((await request(preparer, '/session')).user_id, 'preparer');
  assert.equal((await request(reviewer, '/session')).user_id, 'reviewer');
  const close = await request(reviewer, '/close-periods', 201, {
    json: { client_gstin: client, filing_period: period, owner_user_id: 'preparer', reviewer_user_id: 'reviewer',
      due_date: '2026-04-15', expected_revision: 0 },
  });
  const invoiceNames = ['TARGET', ...Array.from({ length: 21 }, (_, index) => 'MISSING-' + index)];
  const register = tallyRegister(invoiceNames);
  const pending = await ingest(preparer, 'pr', register);
  assert.equal(pending.status, 'awaiting_counterpart');
  const initial = await results(preparer, (await ingest(preparer, 'gstr2b', statement(false))).import_id);
  const missing = initial.data.filter(row => row.mismatch_type === 'MISSING_IN_2B');
  assert.equal(missing.length, 22);
  await preparer.evaluate(() => { location.hash = '#/ledger'; });
  await preparer.waitForSelector('#ledger-mismatch');
  await preparer.select('#ledger-mismatch', 'MISSING_IN_2B');
  const checkbox = '[aria-label="Select reviewable rows on this page"]';
  await preparer.waitForFunction(selector => document.querySelector(selector)?.disabled === false, {}, checkbox);
  await preparer.click(checkbox);
  await preparer.waitForFunction(() => [...document.querySelectorAll('button')]
    .some(button => button.textContent.trim() === 'Open selected cases (22)'));
  await preparer.evaluate(() => [...document.querySelectorAll('button')]
    .find(button => button.textContent.trim() === 'Open selected cases (22)').click());
  await preparer.waitForFunction(() => document.body.innerText.includes('22 opened'));
  const target = missing.find(item => item.invoice_number === 'TARGET');
  const opened = await request(preparer, '/cases?reconciliation_id=' + target.reconciliation_id);
  const existing = await request(preparer, '/cases/batch', 200, { json: { reconciliation_ids: [target.reconciliation_id] } });
  assert.deepEqual(existing.results, [{ reconciliation_id: target.reconciliation_id, outcome: 'existing', case_id: opened.id }]);
  assert.equal(opened.owner_user_id, 'preparer');
  const targetRoute = '/cases/' + opened.id;
  const investigated = await request(preparer, targetRoute + '/investigate', 200, { json: {} });
  assert.equal(investigated.investigation.source, 'rules');
  assert.equal(investigated.investigation.action, 'prepare_outreach');
  console.log('The office investigation used local rules and proposed supplier follow-up.');
  const packRoute = '/close-periods/' + close.id + '/pack';
  const initialPack = await request(reviewer, packRoute);
  const initialBoard = (await request(reviewer, '/close-periods')).data.find(period => period.id === close.id);
  assert.equal(initialBoard.case_count, 22);
  assert.equal(initialBoard.cases_truncated, true);
  assert.equal(initialBoard.cases.length, 20);
  assert.equal(initialPack.preview.cases.length, 22);
  assert.equal(initialPack.preview.unresolved.length, 23);
  await reviewer.evaluate(() => { location.hash = '#/close'; });
  const mine = await reviewer.waitForSelector('[aria-label="Close period filters"] input[type="checkbox"]');
  const [assigned] = await Promise.all([
    reviewer.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/close-periods' && url.searchParams.get('assignment') === 'mine';
    }),
    mine.click(),
  ]);
  assert.equal(assigned.status(), 200);
  assert.deepEqual((await assigned.json()).data.map(row => row.id), [close.id]);
  const periodArticle = `article[aria-labelledby="period-${close.id}"]`;
  await reviewer.waitForSelector(periodArticle);
  console.log('Reviewer found the assigned period from My assignments in the office close board.');
  const nextCases = `${periodArticle} nav[aria-label^="Cases for"] button:last-child`;
  const [casePage] = await Promise.all([
    reviewer.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/close-periods/${close.id}/cases`),
    reviewer.click(nextCases),
  ]);
  assert.equal(casePage.status(), 200);
  const remaining = await casePage.json();
  assert.equal(remaining.case_count, 22);
  assert.equal(remaining.next_offset, null);
  assert.equal(remaining.cases.length, 2);
  const firstIds = new Set(initialBoard.cases.map(row => row.id));
  assert.ok(remaining.cases.every(row => !firstIds.has(row.id)));
  await reviewer.waitForFunction(selector => document.querySelectorAll(selector).length === 2,
    {}, `${periodArticle} .ws-case-list > li`);
  await reviewer.click(`${periodArticle} nav[aria-label^="Cases for"] button:first-child`);
  await reviewer.waitForFunction(selector => document.querySelectorAll(selector).length === 20,
    {}, `${periodArticle} .ws-case-list > li`);
  console.log('Reviewer navigated to the last two cases and back from the period card.');
  const foundOnSecondPage = remaining.cases[0];
  const matchingCount = [...initialBoard.cases, ...remaining.cases]
    .filter(row => row.invoice_number.includes(foundOnSecondPage.invoice_number)).length;
  const search = `${periodArticle} input[type="search"]`;
  await reviewer.type(search, foundOnSecondPage.invoice_number.toLowerCase());
  await reviewer.$eval(search, input => input.form.requestSubmit());
  await reviewer.waitForFunction((selector, invoice, count) => {
    const rows = [...document.querySelectorAll(selector)];
    return rows.length === count && rows.some(row => row.querySelector('a')?.textContent.trim() === invoice);
  }, {}, `${periodArticle} .ws-case-list > li`, foundOnSecondPage.invoice_number, matchingCount);
  await reviewer.$eval(periodArticle, article => {
    [...article.querySelectorAll('button')].find(button => button.textContent.trim() === 'Clear case search').click();
  });
  await reviewer.waitForFunction(selector => document.querySelectorAll(selector).length === 20,
    {}, `${periodArticle} .ws-case-list > li`);
  console.log('Period search found an invoice from page two using lowercase input, then cleared back to the full list.');
  await reviewer.$eval(periodArticle, article => {
    [...article.querySelectorAll('button')].find(button => button.textContent.trim() === 'Review close pack').click();
  });
  const checkPanel = `${periodArticle} [aria-label="GSTR-3B cross-check"]`;
  await reviewer.waitForSelector(`${checkPanel} button`);
  await reviewer.click(`${checkPanel} button`);
  await reviewer.waitForSelector(`${checkPanel} select`);
  await reviewer.select(`${checkPanel} select`, 'draft');
  await reviewer.type(`${checkPanel} input[name="source_reference"]`, 'Fixture portal computation');
  for (const [side, igst] of [['portal', '-4.50'], ['reported', '-4.49']]) {
    await reviewer.type(`${checkPanel} input[name="${side}-igst"]`, igst);
    for (const head of ['cgst', 'sgst_utgst', 'cess']) await reviewer.type(`${checkPanel} input[name="${side}-${head}"]`, '0');
  }
  await reviewer.type(`${checkPanel} textarea`, 'Fixture variance investigated.');
  await reviewer.click(`${checkPanel} button[type="submit"]`);
  await reviewer.waitForSelector(`${checkPanel} table`);
  const displayedVariance = await reviewer.$eval(`${checkPanel} tbody tr td:last-child`, cell => cell.textContent);
  assert.equal(displayedVariance, '₹0.01');
  const corrected = await results(preparer, (await ingest(preparer, 'gstr2b', statement(true))).import_id);
  const match = corrected.data.find(row => row.invoice_number === 'TARGET');
  assert.equal(match.mismatch_type, 'CLEAN_MATCH');
  assert.equal(match.reconciliation_id, opened.reconciliation_id);

  await request(preparer, targetRoute + '/sign-off', 403, { json: { expected_version: opened.evidence_version } });
  await request(reviewer, targetRoute + '/sign-off', 409, { json: { expected_version: opened.evidence_version } });
  await request(reviewer, packRoute + '/sign', 412, { json: { digest: initialPack.digest, disposition: 'Fixture carry-forward.' } });
  const latest = await request(reviewer, targetRoute);
  assert.equal(latest.status, 'awaiting_ca_signoff');
  assert.ok(latest.evidence_version > opened.evidence_version);
  const signedCase = await request(reviewer, targetRoute + '/sign-off', 200, { json: { expected_version: latest.evidence_version } });
  assert.equal(signedCase.status, 'closed');
  assert.equal(signedCase.signoffs.at(-1).actor_user_id, 'reviewer');

  const refreshed = await request(reviewer, packRoute);
  assert.equal(refreshed.preview.cases.length, 22);
  assert.equal(refreshed.preview.rows.length, 23);
  assert.equal(refreshed.preview.unresolved.length, 22);
  const sourceSha = refreshed.preview.inputs.find(input => input.id === pending.import_id).report.source_document.sha256;
  assert.match(sourceSha, /^[a-f0-9]{64}$/);
  assert.ok(!refreshed.preview.unresolved.some(row => row.reconciliation_id === match.reconciliation_id));
  const sign = { json: { digest: refreshed.digest, disposition: 'Carry the remaining synthetic exceptions into April.' } };
  await request(preparer, packRoute + '/sign', 403, sign);
  const receipt = await request(reviewer, packRoute + '/sign', 201, sign);
  const exported = await request(reviewer, packRoute + '/' + receipt.version);
  assert.deepEqual(exported.payload, refreshed.preview);
  assert.equal(exported.payload.gstr3b.entries[0].difference_paise, 1);
  assert.equal(receipt.signer, 'reviewer');
  const signedBoard = (await request(reviewer, '/close-periods')).data;
  assert.equal(signedBoard.find(row => row.id === close.id).latest_pack.source_coverage, 'same');
  assert.equal(signedBoard.find(row => row.filing_period === '2026-04').due_date, null);
  console.log('Two paired browser sessions: associate imported Tally XML and opened 22 cases. Reviewer rejected stale evidence and signed the complete pack.');
  await results(preparer, (await ingest(preparer, 'gstr2b', statement(true, true))).import_id);
  const partialBoard = (await request(reviewer, '/close-periods')).data.find(period => period.id === close.id);
  assert.equal(partialBoard.inputs.coverage, 'partial');
  assert.equal(partialBoard.inputs.skipped_rows, 1);
  assert.equal(partialBoard.latest_pack.source_coverage, 'changed');
  await reviewer.reload();
  await reviewer.waitForFunction(() => document.body.innerText.includes('New source files need review'));
  await reviewer.$eval(`article[aria-labelledby="period-${close.id}"]`, article => {
    [...article.querySelectorAll('button')].find(button => button.textContent.trim() === 'Review close pack').click();
  });
  await reviewer.waitForFunction(version => document.body.innerText.includes(`Current evidence differs from signed version ${version}.`), {}, receipt.version);
  assert.deepEqual(await request(reviewer, packRoute + '/' + receipt.version), exported);
  console.log('A replacement statement flagged the previous signed pack on the board and kept its historical bytes.');
  const qualified = await request(reviewer, packRoute);
  assert.equal(qualified.preview.coverage_qualification.unsupported_rows, 1);
  const noDisposition = await request(reviewer, packRoute + '/sign', 422, { json: { digest: qualified.digest } });
  assert.match(noDisposition.error, /excluded source rows/);
  const qualifiedReceipt = await request(reviewer, packRoute + '/sign', 201, {
    json: { digest: qualified.digest, disposition: 'Review the excluded credit note manually and carry forward open cases.' },
  });
  assert.equal(qualifiedReceipt.unsupported_rows, 1);
  const qualifiedPack = await request(reviewer, packRoute + '/' + qualifiedReceipt.version);
  assert.deepEqual(qualifiedPack.payload.coverage_qualification, qualified.preview.coverage_qualification);
  assert.equal((await request(reviewer, '/close-periods')).data.find(row => row.id === close.id).latest_pack.source_coverage, 'same');
  console.log('A statement with one unsupported credit note was labelled partial. Signing required a disposition and preserved the qualification.');
  await reviewer.goto(new URL('/#/upload/' + client + '/' + pending.import_id, reviewer.url()).href);
  await reviewer.waitForFunction(() => [...document.querySelectorAll('button')]
    .some(button => button.textContent.trim() === 'Download original source'));
  await reviewer.evaluate(() => {
    const original = URL.createObjectURL;
    const click = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = blob => {
      window.__officeDownloadCheck = blob.text();
      return original.call(URL, blob);
    };
    HTMLAnchorElement.prototype.click = function() {
      if (!this.download.startsWith('FinAgent-register-')) click.call(this);
      else HTMLAnchorElement.prototype.click = click;
    };
    [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Download original source').click();
  });
  await reviewer.waitForFunction(() => Boolean(window.__officeDownloadCheck));
  assert.equal(await reviewer.evaluate(() => window.__officeDownloadCheck), register);
  console.log('Reviewer opened the import receipt and downloaded the exact original Tally XML.');
  const adjustmentFixture = readFileSync(path.join(__dirname, '../fixtures/gstr2b/amendments-synthetic.json'), 'utf8');
  const adjusted = await ingest(preparer, 'gstr2b', adjustmentFixture);
  assert.equal(adjusted.summary.skipped, 0);
  assert.equal(adjusted.summary.quarantined_adjustments, 1);
  assert.match(adjusted.issues[0].problem, /allocation not found/);
  const output = await results(preparer, adjusted.import_id);
  assert.deepEqual(output.data.filter(row => row.is_credit_adjustment).map(row => row.adjustment_itc_paise).sort((a, b) => a - b), [-362, 541]);
  assert.equal(output.data.find(row => row.invoice_number === 'TARGET').document_section, 'B2BA');
  const adjustedPack = await request(reviewer, packRoute);
  assert.deepEqual(adjustedPack.preview.coverage_qualification, {
    unsupported_rows: 0, quarantined_adjustments: 1, description: 'Partial coverage: 1 statement adjustment quarantined',
  });
  assert.ok(adjustedPack.preview.rows.find(row => row.invoice_number === 'CN-A-REVISED').original_gstr2b_id);
  await request(reviewer, packRoute + '/sign', 422, { json: { digest: adjustedPack.digest } });
  console.log('Adjustment receipt and close pack: zero skipped, one quarantined, signed paise -362 / +541; qualification requires a disposition.');
  return { packRoute, receipt, exported, sourceId: pending.import_id, sourceBytes: register, sourceSha };
}

module.exports = { exerciseHandoff };
