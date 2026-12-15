const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const puppeteer = require('puppeteer-core');
const root = process.env.T011_REVIEW_ROOT || path.resolve(__dirname, '../..');
const { createHealthHandlers } = require(path.join(root, 'server/routes/health'));

test('Chrome shows one CA policy form and keeps associates read-only', { timeout: 45000 }, async () => {
  const app = express();
  app.use(express.json());
  let mode = 'rules';
  let probes = 0;
  const tenant = 'synthetic-office';
  const policy = () => ({ mode, allowed_cloud: false, set_at: null, set_by: null });
  const config = { auth: { mode: 'office' }, tenant, runtime: { serveWeb: true } };
  const handlers = createHealthHandlers({ config, reconciliation: { isBigQueryConfigured: false },
    ai: { readiness: async () => ({ mode, status: 'reachable', reachable: true }), cloudConfigured: () => false },
    aiPolicy: { read: policy, update: (auth, body) => {
      if (!auth.admin && auth.case_role !== 'ca') return null;
      mode = body.mode;
      return policy();
    } }, checkLocalWorkspace: async () => {} });
  app.use('/api', (req, _res, next) => {
    const actor = req.get('Authorization')?.split(' ').at(-1);
    req.namedFirm = true;
    req.auth = { tenant, clients: [], user_id: actor, case_role: actor === 'fixture-ca' ? 'ca' : 'associate',
      admin: actor === 'fixture-admin' };
    next();
  });
  const aliases = route => ['/api' + route, '/api/v1' + route];
  for (const [route, fn] of [['/session', 'getSession'], ['/health', 'getHealth'], ['/ai-policy', 'getAiPolicy'], ['/ready', 'getReady']]) {
    app.get(aliases(route), handlers[fn]);
  }
  app.get(aliases('/local-ready'), (req, res) => { probes++; return handlers.getLocalReady(req, res); });
  app.post(aliases('/ai-policy'), handlers.updateAiPolicy);
  app.get(/^\/api\//, (_, res) => res.json({ source: 'local', data: [], total: 0, limit: 25, offset: 0 }));
  app.use(express.static(path.join(root, 'dist')));
  app.get('/sign-in', (_, res) => res.sendFile('index.html', { root: path.join(root, 'dist') }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const external = [];
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  const button = (page, label) => page.$$eval('dialog.df-settings button', (buttons, text) =>
    buttons.filter(item => item.textContent.trim() === text).length, label);
  async function member(actor) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (req.url().startsWith(origin + '/')) return req.continue();
      external.push(new URL(req.url()).hostname);
      return req.abort();
    });
    await page.evaluateOnNewDocument(user => sessionStorage.setItem('decisionforge_session_token', user), actor);
    await page.goto(origin + '/sign-in');
    await page.waitForSelector('button[aria-label="Settings"]');
    await page.click('button[aria-label="Settings"]');
    await page.waitForSelector('dialog.df-settings[open]');
    await page.evaluate(() => [...document.querySelectorAll('dialog.df-settings button')].find(item => item.textContent.trim() === 'AI Policy').click());
    try { await page.waitForFunction(() => document.querySelector('dialog.df-settings')?.textContent.includes('Provider status:'), { timeout: 5000 }); }
    catch (error) { console.log(await page.$eval('dialog.df-settings', element => element.innerText)); throw error; }
    return page;
  }
  try {
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || (process.platform === 'win32'
        ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe') : '/usr/bin/google-chrome'),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      headless: true,
    });
    const ca = await member('fixture-ca');
    assert.equal((await ca.$$('dialog.df-settings form')).length, 1);
    assert.equal(await button(ca, 'Test local readiness'), 0);
    const updated = ca.waitForResponse(res => res.url().endsWith('/ai-policy') && res.request().method() === 'POST');
    await ca.select('dialog.df-settings [aria-label="AI Mode"]', 'cloud');
    const consent = await ca.$eval('dialog.df-settings', element => element.innerText);
    assert.match(consent, /Drafts send placeholders, language, audience and mismatch type/);
    assert.match(consent, /Investigations can send the filing period, ITC-at-risk amount, aggregate vendor counts/);
    assert.match(consent, /Invoice numbers, vendor names and GSTINs are not sent/);
    assert.doesNotMatch(consent, /no invoice amounts/i);
    await ca.select('dialog.df-settings [aria-label="AI Mode"]', 'local');
    assert.equal(await button(ca, 'Test local readiness'), 0);
    await ca.click('dialog.df-settings button[type=submit]');
    assert.equal((await updated).status(), 200);
    await ca.waitForSelector('dialog.df-settings button::-p-text(Test local readiness)');
    await ca.click('dialog.df-settings button::-p-text(Test local readiness)');
    await ca.waitForFunction(() => document.querySelector('dialog.df-settings')?.textContent.includes('Local readiness:'));
    assert.equal(probes, 1);
    console.log('CA 1440x900: one form; test control hidden in rules and while local unsaved; tags probe visible after save.');

    const associate = await member('fixture-associate');
    assert.equal((await associate.$$('dialog.df-settings form')).length, 0);
    assert.equal(await button(associate, 'Save policy'), 0);
    assert.equal(await button(associate, 'Test local readiness'), 0);
    assert.equal(await button(associate, 'Check local readiness'), 1);
    const denied = await associate.evaluate(async () => {
      const response = await fetch('/api/v1/ai-policy', { method: 'POST', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('decisionforge_session_token'),
      }, body: JSON.stringify({ mode: 'cloud', allowed_cloud: false }) });
      return response.status;
    });
    assert.equal(denied, 403);
    assert.equal(mode, 'local');
    console.log('Associate 1440x900: no form or save, policy POST 403. Check local readiness is tags-only.');

    const admin = await member('fixture-admin');
    assert.equal((await admin.$$('dialog.df-settings form')).length, 1);
    console.log('Administrator with associate role: real session serializer enabled the editable form.');
    mode = 'cloud';
    const cloudCa = await member('fixture-ca');
    assert.equal(await button(cloudCa, 'Test local readiness'), 0);
    console.log('CA in stored cloud mode: local test control hidden.');
    await ca.close(); await associate.close(); await admin.close(); await cloudCa.close();
    console.log('Blocked ' + external.length + ' non-fixture browser requests.');
  } finally {
    await browser?.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});
