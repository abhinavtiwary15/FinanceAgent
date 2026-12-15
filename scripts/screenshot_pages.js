const fs = require('node:fs/promises');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { getScreenshotConfig } = require('../server/config/env');

async function main() {
  const output = process.argv[2];
  const { token, baseUrl, chromePath } = getScreenshotConfig();
  if (!output || !token) throw new Error('Provide an output directory and DECISIONFORGE_SCREENSHOT_TOKEN.');
  const base = new URL(baseUrl);
  const directory = path.resolve(output);
  await fs.mkdir(directory, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    defaultViewport: { width: 1440, height: 900 },
  });

  try {
    const page = await browser.newPage();
    await page.goto(new URL('#/dashboard', base).href);
    await page.waitForSelector('input[type=password]');
    const signedIn = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session');
    await page.type('input[type=password]', token);
    await page.keyboard.press('Enter');
    if (!(await signedIn).ok()) throw new Error('Screenshot sign-in failed.');
    await page.waitForSelector('nav');
    for (const screen of ['dashboard', 'risk', 'ledger', 'mismatch', 'vendor', 'upload', 'reports']) {
      await page.goto(new URL('#/' + screen, base).href);
      await page.waitForNetworkIdle({ timeout: 15000 });
      await page.screenshot({ path: path.join(directory, screen + '.png') });
      console.log('Captured', screen);
      if (screen === 'ledger' && await page.$('tbody button')) {
        await page.click('tbody button');
        await page.waitForFunction(() => location.hash.startsWith('#/invoice/'));
        await page.waitForNetworkIdle({ timeout: 15000 });
        await page.screenshot({ path: path.join(directory, 'invoice.png') });
        console.log('Captured invoice');
      }
    }
    await page.click('button[aria-label="Settings"]');
    await page.waitForSelector('dialog[open]');
    await page.screenshot({ path: path.join(directory, 'settings.png') });
    console.log('Captured settings');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
