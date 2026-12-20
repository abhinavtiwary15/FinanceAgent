const assert = require('node:assert/strict');
const { once } = require('node:events');
const { resolve } = require('node:path');
const test = require('node:test');
const express = require('express');
const puppeteer = require('puppeteer-core');
const { chromePath, chromeSkip } = require('../chrome.cjs');
const { token, demoClients } = require('../access-fixtures.cjs');

const landingHeading = 'Client work, from intake to sign-off.';

function waitForHeading(page, text) {
  return page.waitForFunction(expected =>
    document.querySelector('main h1')?.innerText.replace(/\s+/g, ' ').trim() === expected, {}, text);
}

async function openSite(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done, reject) => {
    server.close(error => error ? reject(error) : done());
    server.closeAllConnections();
  }));

  const browser = await puppeteer.launch({
    executablePath: chromePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--touch-events=disabled', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    headless: true,
  });
  t.after(() => browser.close());
  return { browser, origin: 'http://127.0.0.1:' + server.address().port };
}

test('entry routing gives intake precedence and preserves staff hashes and landing anchors', async () => {
  const { parseEntryRoute } = await import('../../src/shared/routes.mjs');
  const intakeToken = 'x'.repeat(43);
  for (const pathname of ['/', '/sign-in']) {
    assert.deepEqual(parseEntryRoute(pathname, '#/intake/' + intakeToken), { surface: 'intake', token: intakeToken });
    for (const hash of ['#/intake', '#/intake/invalid', '#/INTAKE/' + intakeToken, '#/intake%2Finvalid']) {
      assert.equal(parseEntryRoute(pathname, hash).surface, 'invalid-intake');
    }
  }
  for (const hash of ['#/dashboard', '#ledger', '#invoice/' + 'a'.repeat(64), '#/upload/receipt', '#/unknown']) {
    assert.equal(parseEntryRoute('/', hash).surface, 'staff');
  }
  assert.equal(parseEntryRoute('/sign-in', '').surface, 'staff');
  assert.equal(parseEntryRoute('/', '#overview').surface, 'landing');
  assert.equal(parseEntryRoute('/', '').surface, 'landing');
  for (const id of ['workflow', 'product', 'agents', 'guide']) {
    assert.deepEqual(parseEntryRoute('/' + id, ''), { surface: 'public', page: id });
  }
  assert.deepEqual(parseEntryRoute('/docs', ''), { surface: 'documentation', guide: '' });
  assert.deepEqual(parseEntryRoute('/docs/agent-investigation', '#sign-off'),
    { surface: 'documentation', guide: 'agent-investigation' });
});

test('public, staff and intake surfaces stay isolated across sign-in and history navigation', { timeout: 60000, skip: chromeSkip }, async t => {
  const intakeToken = 'x'.repeat(43);
  const client = demoClients[0];
  const app = express();
  let allowStaff = true;
  const intakeReceipts = [];
  const badIntakeHeaders = [];
  app.use(['/api/v1/client-intake', '/api/client-intake'], (req, res, next) => {
    if (req.get('Authorization') === 'Intake ' + intakeToken) return next();
    badIntakeHeaders.push(req.path);
    return res.sendStatus(404);
  });
  app.get(['/api/v1/client-intake', '/api/client-intake'], (_, res) => res.json({ client, period: '2026-03', kinds: ['pr'], receipts: intakeReceipts }));
  app.post(['/api/v1/client-intake/pr', '/api/client-intake/pr'], express.raw({ type: 'multipart/form-data', limit: '4mb' }), (req, res) => {
    if (!req.body?.includes(Buffer.from('name="file"'))) return res.sendStatus(400);
    const receipt = { kind: 'pr', status: 'staged', import_id: 'routing-fixture-receipt' };
    intakeReceipts.push(receipt);
    return res.status(201).json(receipt);
  });
  app.use(['/api/v1', '/api'], (req, res, next) => {
    if (allowStaff && req.get('Authorization') === 'Bearer ' + token) return next();
    return res.status(401).json({ error: 'A valid access token is required.' });
  });
  app.get(['/api/v1/session', '/api/session'], (_, res) => res.json({ tenant: 'routing-fixture', clients: [client], imports_enabled: false }));
  app.get(['/api/v1/health', '/api/health'], (_, res) => res.json({ status: 'ok', auth_mode: 'token', source: 'demo' }));
  for (const path of ['/clients', '/benchmark', '/analytics/trend', '/data-quality']) {
    app.get(['/api/v1' + path, '/api' + path], (_, res) => res.json({ source: 'demo', data: [] }));
  }
  app.get(['/api/v1/reconciliation', '/api/reconciliation'], (_, res) => res.json({ source: 'demo', data: [], total: 0, limit: 25, offset: 0 }));
  app.use(['/api/v1', '/api'], (_, res) => res.sendStatus(404));
  app.use(express.static(resolve('dist')));
  app.get(['/sign-in', '/workflow', '/product', '/agents', '/guide'], (_, res) => res.sendFile('index.html', { root: resolve('dist') }));
  app.get(/^\/docs(?:\/[^/]+)?$/, (_, res) => res.sendFile('index.html', { root: resolve('dist') }));
  const { browser, origin } = await openSite(t, app);
  // Check bundle isolation from fresh documents, where no landing render is
  // still completing while the next document is being activated.
  const isolated = await browser.newPage();
  try {
    // The isolation probes exercise local bundles, including on offline runners.
    await isolated.setRequestInterception(true);
    isolated.on('request', request => {
      const url = new URL(request.url());
      if (url.origin === origin) return request.continue();
      if (url.hostname === 'fonts.googleapis.com') return request.respond({ status: 200, contentType: 'text/css', body: '' });
      return request.abort();
    });
    for (const [path, selector] of [
      ['/sign-in', 'input[type=password]'],
      ['/#/intake/' + intakeToken, 'main input[type=file]'],
    ]) {
      const requests = [];
      const collect = request => requests.push(new URL(request.url()).pathname);
      isolated.on('request', collect);
      await isolated.goto(origin + path);
      await isolated.waitForSelector(selector);
      await isolated.waitForNetworkIdle();
      isolated.off('request', collect);
      assert(!requests.some(path => /\/(LandingPage|FinancialLedgerScene)-/.test(path)));
    }
  } finally {
    await isolated.close();
  }
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  page.setDefaultTimeout(10000);
  const apiRequests = [];
  const intakeApiRequests = [];
  const bundles = [];
  let holdDocumentation;
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname.startsWith('/api/')) {
        apiRequests.push(url.pathname);
        if (new URL(page.url()).hash.startsWith('#/intake/')) intakeApiRequests.push(url.pathname);
      }
      if (url.pathname.startsWith('/assets/')) bundles.push(url.pathname);
      if (holdDocumentation && /\/Documentation-.*\.js$/.test(url.pathname)) {
        return holdDocumentation(request);
      }
      return request.continue();
    }
    if (url.hostname === 'fonts.googleapis.com') {
      return request.respond({ status: 200, contentType: 'text/css', body: '' });
    }
    return request.abort();
  });

  const visit = pathname => page.goto(origin + pathname, { waitUntil: 'domcontentloaded' });
  const heading = text => waitForHeading(page, text);
  const traverse = async (direction, expected) => {
    await page.evaluate(method => history[method](), direction);
    await heading(expected);
  };
  const alert = text => page.waitForFunction(expected => document.querySelector('[role=alert]')?.textContent.includes(expected), {}, text);
  const signIn = async (value, status) => {
    await page.waitForSelector('input[type=password]:enabled');
    const response = page.waitForResponse(result => result.url() === origin + '/api/v1/session')
      .catch(error => { throw new Error('Awaiting staff sign-in response on ' + new URL(page.url()).pathname, { cause: error }); });
    await page.focus('input[type=password]');
    await page.keyboard.sendCharacter(value);
    await page.keyboard.press('Enter');
    assert.equal((await response).status(), status);
  };

  await visit('/');
  await heading(landingHeading);
  await page.waitForNetworkIdle();
  const { brand } = await import('../../src/shared/brand.mjs');
  assert.equal(await page.$eval('.landing-header .landing-wordmark', node => node.innerText.trim()), brand.name);
  assert.equal(await page.$eval('.office-particles', node => getComputedStyle(node).display), 'none',
    'reduced motion should hide the particle field');
  assert.deepEqual(apiRequests, []);
  assert(bundles.some(path => /\/LandingPage-/.test(path)));
  assert(bundles.every(path => !/\/(StaffWorkspace|ClientIntake|FinancialLedgerScene)-/.test(path)));
  assert.equal(await page.$eval('.office-hero canvas', canvas => canvas.width), 300, 'reduced motion keeps the canvas undrawn');
  await page.waitForFunction(() => document.querySelector('#office button[aria-pressed="true"]') !== null);
  const metadata = await page.evaluate(() => ({
    title: document.title,
    description: document.querySelector('meta[name=description]')?.content,
    canonical: document.querySelector('link[rel=canonical]')?.href,
    social: Object.fromEntries([...document.querySelectorAll('meta[property^="og:"]')].map(tag => [tag.getAttribute('property'), tag.content])),
    icon: document.querySelector('link[rel=icon]')?.getAttribute('href'),
  }));
  assert.deepEqual(metadata, {
    title: brand.browserTitle,
    description: brand.description,
    canonical: origin + '/',
    social: {
      'og:type': 'website',
      'og:site_name': brand.name,
      'og:title': brand.browserTitle,
      'og:description': brand.description,
      'og:url': origin + '/',
      'og:image': new URL(brand.logo.socialImage, origin).href,
      'og:image:alt': brand.logo.socialImageAlt,
      'og:image:width': '1200',
      'og:image:height': '630',
    },
    icon: brand.logo.favicon,
  });
  assert.equal(await page.$eval('.landing-wordmark', link => link.getAttribute('aria-current')), 'page');
  assert.equal(await page.$eval('main', main => main.innerText.includes('Start with a synthetic workspace')), false);
  const publicHeadings = new Map();
  for (const route of ['/workflow', '/product', '/agents', '/guide']) {
    const firstBundle = bundles.length;
    const previousDocument = await page.evaluate(() => performance.timeOrigin);
    await page.click(`#landing-navigation a[href="${route}"]`);
    await page.waitForSelector(`#landing-navigation a[href="${route}"][aria-current="page"]`);
    assert.equal(await page.evaluate(() => performance.timeOrigin), previousDocument);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'public-main');
    const title = await page.$eval('main h1', node => node.innerText.replace(/\s+/g, ' ').trim());
    publicHeadings.set(route, title);
    assert.equal(page.url(), origin + route);
    await page.reload();
    await heading(title);
    await page.waitForSelector('.public-utilities a[href="/"]');
    const appearance = () => page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      text: getComputedStyle(document.querySelector('main')).color,
      surface: getComputedStyle(document.querySelector('.public-page')).background,
      mark: getComputedStyle(document.querySelector('.public-header .public-brand-mark rect')).fill,
    }));
    const original = await appearance();
    await page.click('.public-utilities button');
    const updated = await appearance();
    assert.notEqual(updated.theme, original.theme, route);
    assert.notEqual(updated.text, original.text, route);
    assert.notEqual(updated.surface, original.surface, route);
    assert.equal(updated.mark, original.mark, route + ' keeps the public brand mark legible in both themes');
    await page.reload();
    await heading(title);
    assert.deepEqual(await appearance(), updated);
    if (route === '/product') {
      await page.locator('::-p-aria([name="Invoice Case"][role="button"])').click();
      await t.test('Invoice Case screenshot loads', async () => {
        await page.waitForFunction(() => {
          const image = document.querySelector('#public-workspace-screen img');
          return image?.src.endsWith('/product-invoice.webp') && image.complete && image.naturalWidth > 0;
        });
      });
    }
    if (route === '/agents') {
      await page.locator('::-p-aria([name="Obtain CA approval"][role="button"])').click();
      assert.match(await page.$eval('#public-evidence', section => section.innerText), /exact outreach and reminder/);
    }
    if (route === '/guide') {
      await page.click('.public-faq summary');
      assert.equal(await page.$eval('.public-faq details', details => details.open), true);
    }
    assert(bundles.slice(firstBundle).every(path => !/\/(StaffWorkspace|ClientIntake|FinancialLedgerScene)-/.test(path)));
  }
  assert.equal(new Set(publicHeadings.values()).size, publicHeadings.size);
  t.diagnostic('All four marketing subpages persist the selected theme after refresh.');
  await traverse('back', publicHeadings.get('/agents'));
  await traverse('forward', publicHeadings.get('/guide'));
  assert.equal(await page.$eval('footer a[href^="https://github.com/"]', link => link.getAttribute('href')), brand.repositoryUrl);
  assert.ok(await page.$('footer a[href="/docs/security-limitations"]'));
  const documentationRequest = new Promise(resolve => { holdDocumentation = resolve; });
  const beforeDocumentation = await page.evaluate(() => performance.timeOrigin);
  await page.evaluate(() => {
    window.publicFallbackSeen = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector('.df-bootstrap') || !document.querySelector('main h1')) window.publicFallbackSeen = true;
    });
    observer.observe(document.getElementById('root'), { childList: true, subtree: true });
  });
  await page.click('#landing-navigation a[href="/docs"]');
  const pendingDocumentation = await documentationRequest;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.$eval('main h1', node => node.innerText.replace(/\s+/g, ' ').trim()), publicHeadings.get('/guide'));
  assert.equal(await page.$('.df-bootstrap'), null);
  holdDocumentation = null;
  await pendingDocumentation.continue();
  await heading('Documentation Centre.');
  assert.deepEqual(await page.evaluate(() => [performance.timeOrigin, window.publicFallbackSeen]), [beforeDocumentation, false]);
  t.diagnostic('Public navigation kept the outgoing page visible while the Documentation bundle was delayed.');
  assert.ok(await page.$('#landing-navigation a[href="/docs"][aria-current="page"]'));
  assert.equal(await page.$eval('footer a[href^="https://github.com/"]', link => link.getAttribute('href')),
    'https://github.com/abhinavtiwary15/FinanceAgent');
  assert.equal(await page.title(), 'Documentation Centre | FinAgent');
  await page.click('.docs-complete');
  await heading('Complete Documentation');
  assert.match(await page.$eval('.docs-reading header p', node => node.textContent), /FinAgent/);
  await page.goBack();
  await heading('Documentation Centre.');
  assert.deepEqual(apiRequests, []);
  await page.click('.docs-catalogue a[href="/docs/agent-investigation"]');
  await heading('Agent Investigation');
  await page.click('.docs-toc a[href="#human-approval"]');
  await page.waitForFunction(() => document.activeElement.id === 'human-approval');
  await page.reload();
  await heading('Agent Investigation');
  await page.waitForFunction(() => document.activeElement.id === 'human-approval');
  await traverse('back', 'Agent Investigation');
  await traverse('back', 'Documentation Centre.');
  await traverse('back', publicHeadings.get('/guide'));
  const homeDocument = await page.evaluate(() => performance.timeOrigin);
  await page.click('.public-utilities a[href="/"]');
  await heading(landingHeading);
  assert.equal(page.url(), origin + '/');
  assert.deepEqual(await page.evaluate(() => [performance.timeOrigin, window.scrollY]), [homeDocument, 0]);
  await visit('/#guide');
  await heading(landingHeading);
  assert.equal(page.url(), origin + '/#guide');
  assert.ok(await page.evaluate(() => window.scrollY > 0), '#guide deep link scrolls to the guide section');
  await visit('/#workflow');
  await heading(landingHeading);
  const workflowY = await page.evaluate(() => window.scrollY);
  assert.ok(workflowY > 0, '#workflow deep link scrolls to the workflow section');
  await page.evaluate(() => { location.hash = '#product'; });
  await page.waitForFunction(prevY => window.scrollY > prevY, {}, workflowY);
  const productY = await page.evaluate(() => window.scrollY);
  await page.goBack();
  await page.waitForFunction(expectedY => Math.abs(window.scrollY - expectedY) < 40, {}, workflowY);
  await page.goForward();
  await page.waitForFunction(expectedY => Math.abs(window.scrollY - expectedY) < 40, {}, productY);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('.landing-header .landing-wordmark .public-brand-mark'),
  ]);
  await heading(landingHeading);
  assert.equal(page.url(), origin + '/');
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  const launch = await page.waitForSelector('a[href="/sign-in"]');
  assert.equal(await launch?.evaluate(link => link.textContent.trim()), 'Launch Workspace');
  await launch.click();
  await heading('Sign in to FinAgent');
  assert.equal(new URL(page.url()).pathname, '/sign-in');
  assert.deepEqual(apiRequests, ['/api/v1/health']);
  const backToLanding = await page.$('main a[href="/"]');
  await backToLanding.click();
  await heading(landingHeading);
  await traverse('back', 'Sign in to FinAgent');
  t.diagnostic('Public navigation, metadata and return to the sign-in form verified.');

  await signIn('invalid-routing-fixture-token', 401);
  await alert('expired or was rejected');
  await signIn(token, 200);
  await heading('GST Reconciliation Console');
  assert.equal(await page.$eval('.df-topbar .df-brand', node => node.innerText.trim()), brand.name);
  await page.waitForFunction(() => location.hash === '#/dashboard');
  await traverse('back', landingHeading);
  await page.waitForSelector('#office button[aria-pressed="true"]');
  assert.equal(apiRequests.filter(path => path === '/api/v1/session').length, 2);
  await traverse('forward', 'GST Reconciliation Console');
  await page.click('.df-dock-button[aria-label="Reconciliation"]');
  await page.waitForSelector('#workspace-category button', { visible: true });
  const ledgerButton = await page.waitForFunction(() => [...document.querySelectorAll('nav button')]
    .find(button => button.textContent.includes('GST Reconciliation Ledger')));
  await ledgerButton.asElement().click();
  await heading('GST Reconciliation Ledger');
  t.diagnostic('Launch, session restoration and staff navigation verified.');
  await traverse('back', 'GST Reconciliation Console');
  await traverse('forward', 'GST Reconciliation Ledger');

  const workspaceDocument = await page.evaluate(() => performance.timeOrigin);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('.df-topbar .df-brand'),
  ]);
  await heading('GST Reconciliation Console');
  assert.notEqual(await page.evaluate(() => performance.timeOrigin), workspaceDocument);

  assert.deepEqual(await page.$$eval('.df-shell a[href="/"]', links => links
    .filter(link => link.getClientRects().length)
    .map(link => link.getAttribute('aria-label') || link.textContent.trim())), ['Back to Website']);
  await page.click('.df-command-trigger');
  await page.waitForSelector('.df-command[open] [role="combobox"]:focus');
  assert.equal(await page.$$eval('.df-command [role="option"]', items =>
    items.some(item => item.textContent.includes('Invoice Detail'))), false);
  await page.type('.df-command [role="combobox"]', 'back to website');
  assert.equal(await page.$$eval('.df-command [role="option"]', items =>
    items.filter(item => item.textContent.includes('Back to Website')).length), 1);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.df-command-trigger:focus');
  await page.click('.df-dock-button[aria-label="Back to Website"]');
  await heading(landingHeading);
  assert.equal(await page.evaluate(() => Boolean(sessionStorage.getItem('decisionforge_session_token'))), true);
  await page.click('.landing-header a[href="/sign-in"]');
  await heading('GST Reconciliation Console');

  await page.click('.df-command-trigger');
  await page.waitForSelector('.df-command[open] [role="combobox"]:focus');
  await page.type('.df-command [role="combobox"]', 'back to website');
  await page.keyboard.press('Enter');
  await heading(landingHeading);
  await page.click('.landing-header a[href="/sign-in"]');
  await heading('GST Reconciliation Console');

  await page.setViewport({ width: 390, height: 844 });
  assert.equal(await page.$$eval('.df-shell a[href="/"]', links =>
    links.filter(link => link.getClientRects().length).length), 0);
  await page.click('.df-mobile-trigger');
  assert.deepEqual(await page.$$eval('#workspace-navigation[open] a[href="/"]', links =>
    links.map(link => link.textContent.trim())), ['Back to Website']);
  await page.click('#workspace-navigation[open] a[href="/"]');
  await heading(landingHeading);
  await page.click('.landing-header a[href="/sign-in"]');
  await heading('GST Reconciliation Console');
  await page.setViewport({ width: 1280, height: 900 });

  const intake = '/?client=fixture#/intake/' + intakeToken;
  const beforeIntakeBundles = bundles.length;
  await visit(intake);
  await heading('Submit GST documents');
  const upload = await page.waitForSelector('input[type=file]');
  await upload.uploadFile(resolve('data/purchase_register_500.csv'));
  await page.click('form button[type=submit]');
  await page.waitForFunction(() => document.body.innerText.includes('Awaiting firm review'));
  assert.equal(page.url(), origin + intake);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.innerText.includes('routing-fixture-receipt'));
  assert(intakeApiRequests.every(path => path.startsWith('/api/v1/client-intake')), JSON.stringify(intakeApiRequests));
  assert.deepEqual(badIntakeHeaders, []);
  assert(bundles.slice(beforeIntakeBundles).every(path => !/\/FinancialLedgerScene-/.test(path)), 'intake should not load the renderer');

  const beforeInvalid = apiRequests.length;
  await page.evaluate(() => { location.hash = '#/intake/too-short'; });
  await heading('Invalid upload link');
  await alert('Ask your firm');
  assert.equal(apiRequests.length, beforeInvalid);
  await traverse('back', 'Submit GST documents');
  await traverse('forward', 'Invalid upload link');
  t.diagnostic('Scoped intake, invalid link handling and history verified.');

  const beforeStaffBundles = bundles.length;
  await visit('/#/ledger');
  await heading('GST Reconciliation Ledger');
  await page.click('button[aria-label="Sign out"]');
  await heading('Sign in to FinAgent');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('decisionforge_session_token')), null);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await heading('Sign in to FinAgent');
  await signIn(token, 200);
  await heading('GST Reconciliation Ledger');
  assert.equal(new URL(page.url()).hash, '#/ledger');

  // Model restoration of a cached staff document after sign-out elsewhere in this tab.
  const restored = page.waitForNavigation({ waitUntil: 'domcontentloaded' })
    .catch(error => { throw new Error('Awaiting reload of cached staff page', { cause: error }); });
  await page.evaluate(() => {
    sessionStorage.removeItem('decisionforge_session_token');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await restored;
  await heading('Sign in to FinAgent');
  await signIn(token, 200);
  await heading('GST Reconciliation Ledger');
  assert(bundles.slice(beforeStaffBundles).every(path => !/\/FinancialLedgerScene-/.test(path)), 'staff routes should not load the renderer');

  allowStaff = false;
  await page.evaluate(() => { location.hash = '#/risk'; });
  await heading('Sign in to FinAgent');
  await alert('expired or was rejected');
  assert.equal(new URL(page.url()).hash, '#/risk');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('decisionforge_session_token')), null);
});

test('mobile navigation stays public and the landing workflow and motion are usable', { timeout: 60000, skip: chromeSkip }, async t => {
  const app = express();
  app.use(express.static(resolve('dist')));
  app.get('/workflow', (_, res) => res.sendFile('index.html', { root: resolve('dist') }));
  const { browser, origin } = await openSite(t, app);
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === origin) return request.continue();
    if (url.hostname === 'fonts.googleapis.com') {
      return request.respond({ status: 200, contentType: 'text/css', body: '' });
    }
    return request.abort();
  });
  const visit = pathname => page.goto(origin + pathname, { waitUntil: 'domcontentloaded' });
  const heading = text => waitForHeading(page, text);

  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  const workflowHeading = "From source files to a signed close.";
  const mobileNetwork = await page.createCDPSession();
  await mobileNetwork.send('Network.enable');
  const mobileApiRequests = [];
  mobileNetwork.on('Network.requestWillBeSent', ({ loaderId, request }) => {
    const url = new URL(request.url);
    if (url.origin === origin && url.pathname.startsWith('/api/')) mobileApiRequests.push({ loaderId, path: url.pathname });
  });
  for (const width of [768, 390]) {
    await page.setViewport({ width, height: 844 });
    await visit('/');
    await heading(landingHeading);
    const menu = await page.waitForSelector('button[aria-controls="landing-navigation"]', { visible: true });
    await menu.focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#landing-navigation[data-open="true"]', { visible: true });
    await page.keyboard.press('Tab');
    const firstMenuLink = await page.evaluate(() => ({
      inNav: Boolean(document.activeElement?.closest('#landing-navigation')),
      href: document.activeElement?.getAttribute('href'),
    }));
    assert.deepEqual(firstMenuLink, { inNav: true, href: '/workflow' }, 'Tab after opening menu focuses first nav link at ' + width + 'px');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.getAttribute('aria-controls') === 'landing-navigation' &&
      document.activeElement.getAttribute('aria-expanded') === 'false');
  }
  const { frameTree } = await mobileNetwork.send('Page.getFrameTree');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#landing-navigation[data-open="true"]', { visible: true });
  await page.click('#landing-navigation a[href="/workflow"]');
  await heading(workflowHeading);
  assert.equal(page.url(), origin + '/workflow');
  await page.waitForFunction(() => !document.querySelector('#landing-navigation').offsetWidth);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(mobileApiRequests.filter(request => request.loaderId === frameTree.frame.loaderId), []);
  await mobileNetwork.detach();

  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.setViewport({ width: 1280, height: 900 });
  await visit('/');
  await heading(landingHeading);
  assert.equal(await page.$eval('.office-particles', node => getComputedStyle(node).display), 'block');
  const particleFrame = () => page.$eval('.office-particles', canvas => canvas.toDataURL());
  await page.waitForFunction(() => document.querySelector('.office-particles').width > 300);
  const stillFrame = await particleFrame();
  await page.$eval('.office-hero', hero => hero.dispatchEvent(
    new PointerEvent('pointermove', { pointerType: 'touch', clientX: 240, clientY: 280 })));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await particleFrame(), stillFrame, 'touch leaves the particle field static');
  await page.mouse.move(330, 280);
  await page.waitForFunction(frame => document.querySelector('.office-particles').toDataURL() !== frame, {}, stillFrame);

  for (const width of [390, 768, 1440]) {
    await page.setViewport({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const logoState = await page.evaluate(async () => {
      const mark = document.querySelector('.public-header .public-brand-mark');
      const box = mark?.getBoundingClientRect();
      const iconHref = document.querySelector('link[rel=icon]')?.getAttribute('href');
      const res = iconHref ? await fetch(iconHref) : null;
      const bytes = res ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array();
      return {
        hasMark: Boolean(mark),
        hasBadge: Boolean(mark?.querySelector('rect[fill="#14171F"]')),
        hasCheck: Boolean(mark?.querySelector('path[stroke="#6D4AFF"]')),
        width: box?.width || 0,
        iconHref,
        iconStatus: res?.status || 0,
        isPng: bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47,
      };
    });
    assert.equal(logoState.hasMark, true, 'Option A SVG mark renders at ' + width + 'px');
    assert.equal(logoState.hasBadge, true, 'Option A dark badge rect present at ' + width + 'px');
    assert.equal(logoState.hasCheck, true, 'Option A violet check path present at ' + width + 'px');
    assert.ok(logoState.width >= 20, 'Option A mark has visible width at ' + width + 'px');
    assert.equal(logoState.iconHref, '/favicon.png');
    assert.equal(logoState.iconStatus, 200);
    assert.equal(logoState.isPng, true, '/favicon.png returns valid PNG bytes');
    for (const [index, text] of ['still outstanding', 'disagree', 'ready for CA review'].entries()) {
      const button = await page.waitForSelector('#office button[aria-controls="office-detail-' + index + '"]', { visible: true });
      await button.focus();
      await page.keyboard.press('Enter');
      assert.equal(await button.evaluate(node => node.getAttribute('aria-pressed')), 'true');
      const detail = await page.waitForSelector('#office-detail-' + index, { visible: true });
      assert.match(await detail.evaluate(node => node.textContent), new RegExp(text));
      assert.equal(await page.$$eval('#office article:not([hidden])', panels => panels.length), 1);
    }
  }
  const hindiButton = await page.waitForSelector('.office-lang-switch button[lang="hi"]', { visible: true });
  await hindiButton.focus();
  await page.keyboard.press('Enter');
  assert.equal(await hindiButton.evaluate(node => node.getAttribute('aria-pressed')), 'true');
  assert.match(await page.$eval('#office-detail-2', node => node.textContent), /CA समीक्षा/);
  assert.equal(await page.$eval('#office-detail-2 h3', node => node.closest('[lang]')?.getAttribute('lang')), 'hi');
  assert.equal(await page.$eval('#office .office-list', node => node.closest('[lang]')?.getAttribute('lang')), 'hi');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const englishButton = await page.waitForSelector('.office-lang-switch button:not([lang="hi"])', { visible: true });
  await englishButton.focus();
  await page.keyboard.press('Enter');
  assert.equal(await englishButton.evaluate(node => node.getAttribute('aria-pressed')), 'true');
  assert.notEqual(await page.$eval('#office-detail-2 h3', node => node.closest('[lang]')?.getAttribute('lang')), 'hi');

  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.office-particles')).display === 'none');
  const underlineDuration = await page.$eval('.public-header .landing-nav-links a',
    link => getComputedStyle(link, '::after').transitionDuration);
  assert.equal(underlineDuration, '0s', 'nav underline pseudo-element transition is 0s under reduced motion');
  assert.equal(await page.$eval('#office-detail-2', node => node.hidden), false);
  t.diagnostic('Particle field responds to mouse and respects touch and reduced motion. All three client stages and Hindi preview open by keyboard.');

  await page.evaluate(() => window.scrollTo({ top: 700, behavior: 'instant' }));
  assert.ok(await page.evaluate(() => window.scrollY > 0));
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('.landing-header .landing-wordmark span:last-child'),
  ]);
  await heading(landingHeading);
  assert.equal(page.url(), origin + '/');
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await page.waitForSelector('#office button[aria-pressed="true"]', { visible: true });
});

test('public and documentation routes share light/dark theme parity, Manrope type, zero 390px overflow, and docs search/anchors', { timeout: 60000, skip: chromeSkip }, async t => {
  const app = express();
  app.use(express.static(resolve('dist')));
  app.get(['/workflow', '/product', '/agents', '/guide'], (_, res) => res.sendFile('index.html', { root: resolve('dist') }));
  app.get(/^\/docs(?:\/[^/]+)?$/, (_, res) => res.sendFile('index.html', { root: resolve('dist') }));
  const { browser, origin } = await openSite(t, app);
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === origin) return request.continue();
    if (url.hostname === 'fonts.googleapis.com') {
      return request.respond({ status: 200, contentType: 'text/css', body: '' });
    }
    return request.abort();
  });

  const { guides } = await import('../../src/features/docs/guides.mjs');
  const publicPaths = ['/', '/workflow', '/product', '/agents', '/guide', '/docs', '/docs/complete', ...guides.map(guide => '/docs/' + guide.id)];
  const readSurfaceState = () => page.evaluate(() => {
    const header = document.querySelector('.public-header');
    const utilities = document.querySelector('.public-utilities');
    const surface = document.querySelector('.public-surface');
    const footer = document.querySelector('.public-footer');
    const h1 = document.querySelector('main h1');
    const h2 = document.querySelector('main h2');
    return {
      theme: document.documentElement.dataset.theme || 'light',
      headerBg: getComputedStyle(header).backgroundColor,
      surfaceBg: getComputedStyle(surface).backgroundColor,
      utilitiesBg: utilities ? getComputedStyle(utilities).backgroundColor : null,
      footerBg: getComputedStyle(footer).backgroundColor,
      h1Color: getComputedStyle(h1).color,
      h1Font: getComputedStyle(h1).fontFamily,
      h2Font: h2 ? getComputedStyle(h2).fontFamily : null,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });

  for (const route of publicPaths) {
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.setItem('decisionforge_theme', 'light'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.public-surface main h1');

    const light = await readSurfaceState();
    assert.equal(light.theme, 'light', route + ' light theme attribute');
    assert.equal(light.headerBg, 'rgb(255, 255, 255)', route + ' light header background');
    assert.equal(light.surfaceBg, 'rgb(255, 255, 255)', route + ' light body background');
    assert.equal(light.footerBg, 'rgb(245, 247, 252)', route + ' light footer background');
    if (light.utilitiesBg !== null) {
      assert.equal(light.utilitiesBg, 'rgb(245, 247, 252)', route + ' light utilities background');
    }
    assert.equal(light.h1Color, 'rgb(20, 23, 31)', route + ' light h1 ink');
    assert.match(light.h1Font, /Manrope/i, route + ' uses Manrope for h1');
    assert.doesNotMatch(light.h1Font, /Cormorant/i, route + ' does not use serif for h1');
    if (light.h2Font) {
      assert.doesNotMatch(light.h2Font, /Cormorant/i, route + ' does not use serif for h2');
    }

    await page.setViewport({ width: 390, height: 844 });
    assert.equal((await readSurfaceState()).overflow, false, route + ' has zero horizontal overflow at 390px in light theme');

    const toggleSelector = route === '/' ? '.public-header .landing-nav-actions .df-icon-button' : '.public-utilities button';
    await page.click(toggleSelector);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await page.evaluate(() => localStorage.getItem('decisionforge_theme')), 'dark', route + ' persists dark theme');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.public-surface main h1');

    const darkMobile = await readSurfaceState();
    assert.equal(darkMobile.theme, 'dark', route + ' persists dark theme after reload');
    assert.equal(darkMobile.overflow, false, route + ' has zero horizontal overflow at 390px in dark theme');
    assert.equal(darkMobile.headerBg, 'rgb(20, 24, 36)', route + ' dark header background');
    assert.equal(darkMobile.surfaceBg, 'rgb(20, 24, 36)', route + ' dark body background');
    assert.equal(darkMobile.footerBg, 'rgb(27, 33, 49)', route + ' dark footer background');
    if (darkMobile.utilitiesBg !== null) {
      assert.equal(darkMobile.utilitiesBg, 'rgb(27, 33, 49)', route + ' dark utilities background');
    }
    assert.equal(darkMobile.h1Color, 'rgb(244, 246, 252)', route + ' dark h1 ink');
  }

  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(origin + '/docs', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#docs-search');
  await page.type('#docs-search', 'evidence provenance');
  await page.waitForSelector('.docs-search-results ul a');
  const searchHref = await page.$eval('.docs-search-results ul a', link => link.getAttribute('href'));
  assert.equal(searchHref, '/docs/agent-investigation#trace-and-provenance');
  await page.click('.docs-search-results ul a');
  await waitForHeading(page, 'Agent Investigation');
  await page.waitForFunction(() => document.activeElement?.id === 'trace-and-provenance');

  await page.goto(origin + '/docs/complete', { waitUntil: 'domcontentloaded' });
  await waitForHeading(page, 'Complete Documentation');
  await page.click('.docs-toc a[href="#reports-close-packs"]');
  await page.waitForFunction(() => document.activeElement?.id === 'reports-close-packs');
});
