const assert = require('node:assert/strict');
const path = require('node:path');

const client = '29AAAAA0000A1Z5';
const kit = path.resolve('docs/acceptance-kit');

async function button(page, text, scope = 'body') {
  const handle = await page.waitForFunction((text, scope) => [...(document.querySelector(scope)?.querySelectorAll('button') || [])]
    .find(b => b.textContent.trim() === text && !b.disabled), { timeout: 8000 }, text, scope);
  await handle.asElement().click();
  await handle.dispose();
}

async function text(page, value) {
  await page.waitForFunction(value => document.body.innerText.includes(value), { timeout: 8000 }, value);
}

async function request(page, route, payload, expected = 200) {
  const reply = await page.evaluate(async ({route,payload}) => {
    const headers = { Authorization: 'Bearer ' + sessionStorage.getItem('decisionforge_session_token') };
    if(payload) headers['Content-Type']='application/json';
    const r = await fetch('/api/v1'+route,{ headers, method:payload?'POST':'GET', body: payload && JSON.stringify(payload) });
    return { status:r.status, body:await r.json() };
  },{route,payload});
  assert.equal(reply.status,expected,JSON.stringify(reply.body));
  return reply.body;
}

async function upload(page, file, source) {
  await page.goto(new URL('/#/upload', page.url()).href);
  const sourceSelector='.ws-upload-inputs select';
  if (await page.evaluate(() => [...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Start another import'))) {
    console.log('Upload workflow requires Start another import before selecting the next fixture.');
    await button(page,'Start another import');
  }
  await page.waitForSelector(sourceSelector,{ timeout:8000 });
  await page.select(sourceSelector,source);
  const clientInput='input[list="import-clients"]';
  if(await page.$eval(clientInput, i=>i.value)!==client) await page.type(clientInput,client);
  await (await page.waitForSelector('input[type=file]')).uploadFile(path.join(kit,file));
  await button(page,'Stage file');
  if(source==='pr') await text(page,'2 of 3 vouchers accepted');
  const commit=page.waitForResponse(r=>r.url().endsWith('/purchase-register/ingest')&&r.request().method()==='POST');
  await button(page,'Commit import');
  const response=await commit;
  assert.equal(response.status(),202);
  const data=await response.json();
  if(source==='pr') return;
  for(let n=0;n<100;n++){
    const job=await request(page,'/imports/'+data.import_id+'?client_gstin='+client);
    assert.notEqual(job.status,'failed');
    if(job.status==='completed') return;
    await new Promise(r=>setTimeout(r,100));
  }
  throw Error('Import timeout');
}

async function openAudit(page) {
  await page.goto(new URL('/#/ledger',page.url()).href);
  await text(page,'INV-ACC-002');
  await page.evaluate(() => {
    const row=[...document.querySelectorAll('tr')].find(r=>r.querySelector('th')?.innerText==='INV-ACC-002');
    const audit=[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='Audit');
    if (!audit) throw Error('Missing Audit action');
    audit.click();
  });
  await text(page,'Refresh evidence');
}

async function walkLedger(preparer) {
  await upload(preparer,'tally-purchase-vouchers.xml','pr');
  await upload(preparer,'gstr2b-initial.json','gstr2b');
  await preparer.goto(new URL('/#/ledger',preparer.url()).href);
  const box='[aria-label="Select INV-ACC-002 for case opening"]';
  await preparer.waitForSelector(box);
  const state=await preparer.evaluate(()=>{
    return Object.fromEntries(['INV-ACC-001','INV-ACC-002'].map(id=>{
      const row=[...document.querySelectorAll('tr')].find(r=>r.querySelector('th')?.innerText===id);
      return [id,{text:row.innerText,checkbox:Boolean(row.querySelector('input[type=checkbox]'))}];
    }));
  });
  assert.match(state['INV-ACC-001'].text,/Clean match/);
  assert.equal(state['INV-ACC-001'].checkbox,false);
  assert.match(state['INV-ACC-002'].text,/Amount mismatch/);
  assert.equal(state['INV-ACC-002'].checkbox,true);
  console.log('Step 13 Chrome rows:',JSON.stringify(state));
  await preparer.click(box);
  await button(preparer,'Open selected cases (1)');
  const banner='1 opened · 0 already exist · 0 unavailable or no longer actionable';
  await text(preparer,banner);
  console.log('Step 13 Chrome button="Open selected cases (1)" banner="'+banner+'"');

}

async function walk(preparer, reviewer, secondReviewer) {
  await walkLedger(preparer);
  const associate=await request(preparer,'/session');
  const ca=await request(reviewer,'/session');
  const initial=(await request(reviewer,'/close-periods')).data.find(x=>x.filing_period==='2026-03');
  const close=await request(reviewer,'/close-periods',{client_gstin:client,filing_period:'2026-03',owner_user_id:associate.user_id,
    reviewer_user_id:ca.user_id,due_date:'2026-04-20',expected_revision:initial.revision},initial.revision ? 200 : 201);
  const packRoute='/close-periods/'+close.id+'/pack';
  const pack=await request(reviewer,packRoute);
  await request(reviewer,packRoute+'/sign',{digest:pack.digest,disposition:'Review the excluded synthetic voucher and carry forward.'},201);

  await walkStale(reviewer, secondReviewer);
}

async function walkStale(reviewer, secondReviewer) {
  await upload(reviewer,'gstr2b-replacement.json','gstr2b');
  await reviewer.goto(new URL('/#/close',reviewer.url()).href);
  await button(reviewer,'Review close pack');
  const changed='Current evidence differs from signed version 1. A CA needs to review this version.';
  await text(reviewer,changed);
  console.log('Step 17 Chrome pack:',changed);
  await openAudit(reviewer);
  await button(reviewer,'Refresh evidence');
  await text(reviewer,'Awaiting CA sign-off');
  await text(reviewer,'Sign off and close');
  await openAudit(secondReviewer);
  await text(secondReviewer,'Sign off and close');
  const rowStatus=page=>page.$eval('.case-case-status',e=>e.innerText);
  console.log('Step 17 Chrome Session A v2:',await rowStatus(reviewer));
  console.log('Step 17 Chrome Session B sign-off visible');
  await upload(reviewer,'gstr2b-initial.json','gstr2b');
  await openAudit(reviewer);
  await button(reviewer,'Refresh evidence');
  await reviewer.waitForFunction(()=>document.querySelector('.case-case-status')?.innerText.startsWith('Open'));
  console.log('Step 17 Chrome Session A v3:',await rowStatus(reviewer));
  const signOff=secondReviewer.waitForResponse(r=>r.url().endsWith('/sign-off')&&r.request().method()==='POST');
  await button(secondReviewer,'Sign off and close');
  const stale=await signOff;
  const body=await stale.json();
  assert.equal(stale.status(),409);
  assert.equal(body.code,'CASE_EVIDENCE_CHANGED');
  await text(secondReviewer,'Case evidence changed. Reload the case.');
  console.log('Step 17 Chrome stale HTTP',stale.status(),body.code,'alert="Case evidence changed. Reload the case."');
}

async function main(mode) {
  const { launch } = require('puppeteer-core');
  const { privateOfficeOrigin } = require('../../server/auth/office-transport');
  assert.ok(['ledger', 'stale', 'all'].includes(mode), 'Usage: node scripts/acceptance/office-chrome.cjs ledger|stale|all');
  const origin = privateOfficeOrigin(process.env.ACCEPTANCE_OFFICE_URL).origin;
  const args = ['--no-proxy-server'];
  const pin = process.env.ACCEPTANCE_CERT_SPKI;
  if (pin) {
    assert.match(pin, /^[A-Za-z0-9+/]{43}=$/, 'Expected a base64 SHA-256 SPKI digest');
    args.push('--ignore-certificate-errors-spki-list=' + pin);
  }
  const chrome = await launch({ executablePath: process.env.CHROME_PATH ||
    (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'), args });
  async function signIn(codeName, keyName) {
    const code = process.env[codeName];
    const key = process.env[keyName];
    assert.ok(code && key, 'Missing acceptance credentials. See scripts/acceptance/README.md.');
    const context = await chrome.createBrowserContext();
    const page = await context.newPage();
    await page.setRequestInterception(true);
    page.on('request', request => {
      const target = new URL(request.url());
      const remote = ['http:', 'https:'].includes(target.protocol) && target.origin !== origin;
      return remote ? request.abort('blockedbyclient') : request.continue();
    });
    await page.goto(origin + '/office/pair');
    await page.type('#pairing-code', code);
    await Promise.all([page.waitForNavigation(), page.click('form button')]);
    assert.equal(new URL(page.url()).pathname, '/sign-in', 'Office did not accept the pairing code');
    await page.waitForSelector('input[type=password]');
    await page.type('input[type=password]', key);
    await page.click('button[type=submit]');
    await page.waitForFunction(() => location.hash.startsWith('#/dashboard'), { timeout: 8000 });
    return page;
  }
  try {
    const preparer = mode !== 'stale' && await signIn('ACCEPTANCE_ASSOCIATE_PAIR', 'ACCEPTANCE_ASSOCIATE_KEY');
    if (mode === 'ledger') return await walkLedger(preparer);
    const reviewer = await signIn('ACCEPTANCE_REVIEWER_PAIR_A', 'ACCEPTANCE_REVIEWER_KEY');
    const secondReviewer = await signIn('ACCEPTANCE_REVIEWER_PAIR_B', 'ACCEPTANCE_REVIEWER_KEY');
    if (mode === 'stale') await walkStale(reviewer, secondReviewer);
    else await walk(preparer, reviewer, secondReviewer);
  } finally {
    await chrome.close();
  }
}

if (require.main === module) {
  main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
