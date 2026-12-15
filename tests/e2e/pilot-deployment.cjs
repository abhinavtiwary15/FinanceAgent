const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { user, token, authenticated } = require('../access-fixtures.cjs');

const client = '29AAAAA0000A1Z5';
const vendor = '07BBBBB1111B1Z6';
const tenant = 'pilot-fixture';
const registration = user(token, tenant, [client]);

async function startPilot(local, origin = '') {
  const child = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, VERCEL: '', DEMO_MODE: 'false', PORT: '0', DECISIONFORGE_BIND_HOST: '127.0.0.1',
      DECISIONFORGE_SERVE_WEB: 'true', DECISIONFORGE_DATA_DIR: local, DECISIONFORGE_CASE_DIR: '',
      DECISIONFORGE_IMPORT_DIR: '', DECISIONFORGE_REVIEW_DIR: '', DECISIONFORGE_INTAKE_ORIGIN: origin,
      DECISIONFORGE_TENANT: tenant, CASE_GMAIL_ACCESS_TOKEN: '', CASE_GMAIL_REFRESH_TOKEN: '',
      BIGQUERY_CREDENTIALS: 'disabled-for-pilot-test', GEMINI_API_KEY: '',
      ACCESS_USERS_JSON: JSON.stringify([{ ...registration, user_id: 'pilot-reviewer', case_role: 'ca' }]),
    }, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Pilot startup timed out. Run npm run build first.')), 5000);
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Pilot server exited during startup: ' + code)); });
      let output = '';
      child.stdout.on('data', data => {
        output += data;
        const match = /listening at 127\.0\.0\.1:(\d+)/.exec(output);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    return { port, stop: () => stopPilot(child) };
  } catch (error) {
    await stopPilot(child);
    throw error;
  }
}

async function stopPilot(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

test('the built app, authenticated API, and local Python readiness run on one origin', { timeout: 15000 }, async t => {
  const local = await fs.mkdtemp(path.join(os.tmpdir(), 'df-pilot-start-'));
  t.after(() => fs.rm(local, { recursive: true, force: true }));
  const pilot = await startPilot(local);
  try {
    const base = 'http://127.0.0.1:' + pilot.port;
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    const csp = page.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /https:\/\/fonts\.googleapis\.com/);
    assert.match(csp, /https:\/\/fonts\.gstatic\.com/);
    const html = await page.text();
    const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(asset, 'Built frontend script is referenced');
    const bundle = await fetch(base + asset);
    assert.equal(bundle.status, 200);
    assert.match(bundle.headers.get('cache-control'), /immutable/);
    assert.equal(bundle.headers.get('x-frame-options'), 'DENY');
    assert.ok(bundle.headers.get('content-security-policy'));
    await bundle.arrayBuffer();
    if (fsSync.existsSync(path.resolve(__dirname, '../../public/favicon.png'))) {
      assert.equal((await fetch(base + '/favicon.png')).status, 200);
    }
    if (fsSync.existsSync(path.resolve(__dirname, '../../public/finagent-social.png'))) {
      assert.equal((await fetch(base + '/finagent-social.png')).status, 200);
    }
    const spaFallback = await fetch(base + '/unmatched-route');
    assert.equal(spaFallback.status, 200);
    assert.match(spaFallback.headers.get('content-type') || '', /text\/html/);
    assert.equal((await fetch(base + '/api/local-ready')).status, 401);
    const health = await fetch(base + '/api/local-ready', authenticated());
    const readiness = await health.json();
    assert.equal(health.status, 200, JSON.stringify(readiness));
    assert.equal(readiness.import_worker, 'ready');
    assert.equal(readiness.sqlite, 'ready');
    assert.equal(readiness.web_served, true);
    assert.equal((await fetch(base + '/.env')).status, 404);
    console.log('Pilot smoke: built web 200 | bundle 200 | anonymous readiness 401 | SQLite and Python ready');
  } finally {
    await pilot.stop();
  }
});

function tlsRequest(url, ca, options = {}) {
  return new Promise((resolve, reject) => {
    const { body, ...requestOptions } = options;
    const req = https.request(url, { ...requestOptions, ca, signal: AbortSignal.timeout(5000) }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.once('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.once('error', reject);
    req.end(body);
  });
}

function multipart(filename, contentType, contents) {
  const boundary = 'decisionforge-pilot-fixture';
  return {
    method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary },
    body: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n${contents}\r\n--${boundary}--\r\n`,
  };
}

test('an HTTPS gateway preserves scoped client intake and reconciliation across backend restart', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-pilot-tls-'));
  let pilot;
  let gateway;
  try {
    const keyFile = path.join(directory, 'fixture.key');
    const certFile = path.join(directory, 'fixture.crt');
    const openssl = process.env.OPENSSL_PATH || (process.platform === 'win32'
      ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'usr', 'bin', 'openssl.exe') : 'openssl');
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=FinAgent Pilot Fixture', '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', keyFile, '-out', certFile], { stdio: 'pipe', windowsHide: true, timeout: 8000 });
    const [key, cert] = await Promise.all([fs.readFile(keyFile), fs.readFile(certFile)]);
    gateway = https.createServer({ key, cert }, (req, res) => {
      const upstream = http.request({
        hostname: '127.0.0.1', port: pilot.port, path: req.url, method: req.method, headers: req.headers,
      }, reply => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      });
      upstream.on('error', () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      });
      req.on('aborted', () => upstream.destroy());
      req.pipe(upstream);
    }).listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const origin = 'https://127.0.0.1:' + gateway.address().port;
    const local = path.join(directory, 'workspace');
    pilot = await startPilot(local, origin);

    async function request(route, options, status = 200) {
      const result = await tlsRequest(origin + '/api' + route, cert, options);
      assert.equal(result.status, status, route + ' ' + result.body);
      return JSON.parse(result.body);
    }
    const ca = options => authenticated({ ...options, headers: { Origin: origin, ...options?.headers } });
    const post = (body, headers = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    await assert.rejects(tlsRequest(origin + '/'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    assert.match((await tlsRequest(origin + '/', cert)).body, /\/assets\/.*\.js/);
    const close = await request('/close-periods', ca(post({
      client_gstin: client, filing_period: '2026-03', owner_user_id: 'pilot-reviewer',
      reviewer_user_id: 'pilot-reviewer', due_date: '2026-04-15', expected_revision: 0,
    })), 201);
    const intakeRoute = '/close-periods/' + close.id + '/intake-requests';
    const link = await request(intakeRoute, ca(post({ kinds: ['pr'] })), 201);
    const issued = new URL(link.url);
    assert.equal(issued.origin, origin);
    const headers = { Authorization: 'Intake ' + issued.hash.split('/').at(-1), Origin: origin };
    await request('/client-intake', { headers: { ...headers, Origin: 'https://other.example.test' } }, 404);
    await request('/client-intake/gstr2b', { method: 'POST', headers }, 404);
    const upload = multipart('register.csv', 'text/csv',
      `Invoice,Vendor,Taxable,Date,ITC\nPILOT,${vendor},1000,2026-03-10,180\n`);
    const receipt = await request('/client-intake/pr', { ...upload, headers: { ...upload.headers, ...headers } }, 202);
    assert.equal(receipt.status, 'staged');
    const ingest = {
      client_gstin: client, import_id: receipt.import_id, filing_period: '2026-03',
      mapping: { invoice_number: 'Invoice', vendor_gstin: 'Vendor', taxable_value: 'Taxable', invoice_date: 'Date', total_itc_claimed: 'ITC' },
    };
    await request('/purchase-register/ingest', ca(post(ingest, { Origin: 'https://other.example.test' })), 403);
    const committed = await request('/purchase-register/ingest', ca(post(ingest)), 202);
    assert.equal(committed.status, 'awaiting_counterpart');
    await pilot.stop();
    pilot = await startPilot(local, origin);
    const recovered = await request('/client-intake', { headers });
    assert.deepEqual(recovered.receipts.map(item => [item.import_id, item.status]), [[receipt.import_id, 'awaiting_counterpart']]);
    const statement = multipart('statement.json', 'application/json', JSON.stringify({
      gstin: client, fp: '032026', b2b: [{ ctin: vendor, inv: [{ inum: 'PILOT', idt: '2026-03-10', txval: 1000, itc_available: 180 }] }],
    }));
    const staged = await request('/gstr2b/upload?client_gstin=' + client, ca(statement), 201);
    await request('/purchase-register/ingest', ca(post({
      client_gstin: client, filing_period: '2026-03', import_id: staged.import_id,
    })), 202);
    const statementRoute = '/imports/' + staged.import_id;
    let imported;
    for (let attempts = 0; attempts < 80; attempts++) {
      imported = await request(statementRoute + '?client_gstin=' + client, ca());
      if (imported.status === 'completed' || imported.status === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(imported.status, 'completed', imported.reconciliation_error);
    const results = await request(statementRoute + '/results?client_gstin=' + client, ca());
    assert.equal(results.data[0].mismatch_type, 'CLEAN_MATCH');
    await request(intakeRoute + '/' + link.id + '/revoke', ca(post({})));
    await request('/client-intake', { headers }, 404);
    console.log('Pilot HTTPS: trusted TLS | wrong origin 404/403 | wrong document 404 | receipt survives restart | CLEAN_MATCH');
  } finally {
    if (pilot) await pilot.stop();
    if (gateway) await new Promise(resolve => gateway.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
