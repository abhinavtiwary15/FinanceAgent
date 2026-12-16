const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const puppeteer = require('puppeteer-core');
const { chromePath, chromeSkip } = require('../chrome.cjs');

test('a judge can run the bundled synthetic demonstration in Chrome', { timeout: 45000, skip: chromeSkip }, async () => {
  const child = spawn(process.execPath, ['scripts/agent-demo.cjs'], {
    stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  let browser;
  let recording;
  let downloads;
  try {
    const { url } = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Synthetic demo startup timed out.')), 12000);
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Synthetic demo exited: ' + code)); });
      let output = '';
      child.stdout.on('data', data => {
        output += data;
        const url = /Open (http:\/\/127\.0\.0\.1:\d+\/#\/close)/.exec(output)?.[1];
        if (url && output.includes('Open demo mode active')) { clearTimeout(timer); resolve({ url }); }
      });
    });
    browser = await puppeteer.launch({
      executablePath: chromePath,
      args: ['--no-sandbox', '--disable-setuid-sandbox'], headless: true,
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1366, height: 900, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const origin = new URL(url).origin;
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith(origin) ? request.continue() : request.abort());
    page.setDefaultTimeout(9000);
    const visible = text => page.waitForFunction(value => document.body.innerText.includes(value), {}, text);
    const caption = async (text, section) => {
      if (!recording) return;
      await page.evaluate(({ value, selector }) => {
        if (selector) document.querySelector(selector)?.scrollIntoView({ block: 'start' });
        let label = document.querySelector('#capture-caption');
        if (!label) {
          label = document.createElement('div');
          label.id = 'capture-caption';
          Object.assign(label.style, { position: 'fixed', bottom: '22px', left: '280px', right: '24px',
            zIndex: 999, pointerEvents: 'none', padding: '14px 18px', borderLeft: '5px solid #c18b3d',
            background: '#241e17', color: '#fff8ed', font: '600 21px system-ui', borderRadius: '3px' });
          document.body.append(label);
        }
        label.textContent = value;
      }, { value: text, selector: section });
      await new Promise(resolve => setTimeout(resolve, 3300));
    };
    async function click(text) {
      const found = await page.waitForFunction(value => [...document.querySelectorAll('button,a')].some(element =>
        !element.disabled && element.textContent.trim() === value), {}, text);
      await found.dispose();
      await page.evaluate(value => [...document.querySelectorAll('button,a')].find(element =>
        !element.disabled && element.textContent.trim() === value).click(), text);
    }
    await page.goto(url);
    await visible('Public demo. Synthetic data only. Do not upload real client records.');
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('button[aria-label="Sign out"]'))), false);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('input[type="password"]'))), false);
    await visible('SYNTHETIC DEMO · Scripted planner and simulated mailbox');
    await visible('Missing GSTR-2B statement');
    await visible('Internal preparer review');
    await visible('Vendor follow-up needs approval');
    const supplierGroups = await page.$$eval('article select', selects => selects
      .map(select => [...select.options].slice(1).map(option => option.textContent.trim())));
    assert.deepEqual(supplierGroups, [
      ['07DDDDD3333D1Z2 · 1 open case shown'],
      ['07DDDDD3333D1Z2 · 1 open case shown'],
    ]);
    await page.select('article select', '07DDDDD3333D1Z2');
    assert.deepEqual(await page.$$eval('article select', selects => selects.map(select => select.value)),
      ['07DDDDD3333D1Z2', '']);
    if (process.env.DF_AGENT_DEMO_RECORDING) {
      const target = await fs.open(process.env.DF_AGENT_DEMO_RECORDING, 'wx');
      await target.close();
      await page.addStyleTag({ content: '.material-symbols-outlined { visibility: hidden; max-width: 24px; overflow: hidden }' });
      recording = await page.screencast({ path: process.env.DF_AGENT_DEMO_RECORDING, format: 'mp4', fps: 24 });
    }
    await caption('FinAgent gives a CA firm one board for each client’s GST close and its blockers.');
    await click('Open supplier case');
    await visible('Scripted fixture planner');
    await visible('CA approval required');
    await visible('Proposed next action');
    const trace = await page.$$eval('.case-trace-step', steps => steps.map(step => ({
      provenance: step.querySelector('.case-provenance').textContent.trim(),
      tool: step.querySelector('.case-tool-id').textContent.trim(),
    })));
    assert.ok(trace.length >= 2 && trace.every(step => step.provenance === 'Scripted' && step.tool));
    await visible('Messages are processed in a simulated mailbox.');
    for (const [width, height] of [[1366, 1100], [900, 950], [390, 844]]) {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await page.evaluate(() => document.fonts.ready);
      const fitsViewport = await page.evaluate(() => {
        const viewportWidth = document.documentElement.clientWidth;
        return document.documentElement.scrollWidth <= viewportWidth &&
          ['.case-review-grid', '.case-approval-form'].every(selector => {
            const bounds = document.querySelector(selector)?.getBoundingClientRect();
            return bounds?.width > 0 && bounds.left >= 0 && bounds.right <= viewportWidth + 1;
          });
      });
      assert.ok(fitsViewport, 'Invoice Case and outreach approval fit the ' + width + 'px viewport');
    }
    await page.setViewport({ width: 1366, height: 1100, deviceScaleFactor: 1 });
    const screenshotDir = process.env.DF_AGENT_SCREENSHOTS_DIR;
    if (screenshotDir) {
      await fs.mkdir(screenshotDir, { recursive: true });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({path: path.join(screenshotDir, '11-invoice-case.png')});
      const approval = await page.waitForSelector('.case-approval-form');
      await approval.screenshot({path: path.join(screenshotDir, '15-ca-outreach-approval.png')});
    }
    await visible('No matching entry in the GSTR-2B records used for reconciliation');
    await caption('The planner checked the statement and found a missing invoice. The CA reviews the exact email and reminder.', '[aria-label="Reconciliation case"]');
    await click('Approve both messages');
    await visible('First email · Queued');
    await click('Process queued actions');
    await visible('1 first emails');
    await caption('The worker sends only the approved first email. The reminder waits for its scheduled time.');
    const crossOriginRestart = await fetch(origin + '/api/agent-sandbox/restart', {
      method: 'POST', headers: { Origin: 'http://evil.example' },
    });
    assert.equal(crossOriginRestart.status, 403);
    await click('Restart demo worker');
    await visible('Worker restarted · Run 2');
    await visible('1 first emails · 0 reminders');
    await visible('First email · Sent');
    await caption('The replacement worker keeps the sent receipt and the scheduled reminder.');
    await click('Simulate supplier reply');
    await visible('Supplier reply received');
    await visible('Reminder · Canceled');
    await page.waitForFunction(() => {
      const toolResults = [...document.querySelectorAll('summary')].find(item => item.textContent === 'Tool results');
      if (!toolResults?.parentElement.textContent.includes('Supplier reply recorded')) return false;
      toolResults.parentElement.open = true;
      return true;
    });
    await visible('First email sent · Reminder canceled · Supplier reply recorded');
    await visible('Step 5');
    await visible('Scripted');
    if (screenshotDir) {
      const investigation = await page.waitForSelector('.case-investigation');
      await investigation.screenshot({path: path.join(screenshotDir, '12-investigation-trace.png')});
    }
    await click('Load unchanged statement');
    await visible('Latest evidence');
    await visible('Await fresh statement evidence');
    await caption('The reply cancels the reminder. A fresh statement still omits the invoice, so the case stays open.', '[aria-label="Reconciliation case"]');
    await click('Load corrected statement');
    await visible('Awaiting CA sign-off');
    assert.equal(await page.evaluate(() => document.body.innerText.includes('A fresh statement is needed to verify a correction.')), false);
    await caption('The corrected statement clears the discrepancy. The CA reviews both source rows before signing.', '[aria-label="Reconciliation case"]');
    await click('Sign off and close');
    await page.waitForFunction(() => {
      const timeline = [...document.querySelectorAll('summary')].find(summary => summary.textContent === 'Case event history');
      if (!timeline?.parentElement.textContent.includes('CA signed the case')) return false;
      timeline.click();
      return true;
    });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('details[open] li p:first-child')]
      .some(label => label.textContent === 'Reminder · Canceled')), true);
    await caption('The case history records the canceled reminder and the CA’s sign-off.', 'details[open] ol');
    await visible('Closed · Owner judge');
    await page.evaluate(() => { location.hash = '#/close'; });
    await visible('Missing GSTR-2B statement');
    const card = await page.waitForFunction(() => [...document.querySelectorAll('article')].find(element => element.innerText.includes('09CCCCC2222C1Z3')));
    const packButton = await card.evaluateHandle(element => [...element.querySelectorAll('button')].find(button => button.textContent.trim() === 'Review close pack'));
    await packButton.asElement().click();
    await visible('2 source rows');
    await page.type('textarea[name=disposition]', 'Review the remaining unmatched statement row next month.');
    await click('Sign this version');
    await visible('Version 1 signed by judge');
    await caption('The signed working paper preserves the reconciled rows and carries outstanding work into the next period.', '[aria-label="Close pack"]');
    downloads = await fs.mkdtemp(path.join(os.tmpdir(), 'df-demo-pack-'));
    const cdp = await page.createCDPSession();
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await click('Download version 1 PDF');
    let pdf;
    for (let attempt = 0; attempt < 80; attempt++) {
      const filename = (await fs.readdir(downloads)).find(name => name.endsWith('.pdf'));
      if (filename) {
        pdf = await fs.readFile(path.join(downloads, filename));
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(pdf?.toString('binary').startsWith('%PDF-'), 'The signed pack should download as a PDF.');
    assert.match(pdf.toString('binary'), /\/FontFile2\b/);
    if (process.env.DF_SIGNED_PACK_PDF_PATH) await fs.writeFile(process.env.DF_SIGNED_PACK_PDF_PATH, pdf, { flag: 'wx' });
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      click('Reset demo'),
    ]);
    await visible('Vendor follow-up needs approval');
    await visible('0 first emails · 0 reminders · Worker running');
    assert.deepEqual(errors, []);
    console.log('Demo browser: three blockers → scripted investigation → one simulated email → worker restarted, no replay → canceled reminder → corrected evidence → signed pack PDF downloaded');
  } finally {
    if (recording) await recording.stop();
    if (browser) await browser.close();
    if (downloads) await fs.rm(downloads, { recursive: true, force: true });
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
});
