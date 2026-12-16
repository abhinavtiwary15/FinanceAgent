const assert = require('node:assert/strict');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs/promises');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { existsSync } = require('node:fs');
const { findOpenSsl, findWindowsPowerShell } = require('../test-executables.cjs');
const { chromePath, chromeSkip } = require('../chrome.cjs');
const { officeDatabasePath, provisionOfficeUser } = require('../../server/auth/providers/office');
const { createOfficeDevices } = require('../../server/auth/office-devices');
const { inspectOfficeCertificate, privateOfficeOrigin, validateCertificatePin, matchesOfficeCertificate } =
  require('../../server/auth/office-transport');
const runExecutable = promisify(execFile);

async function verifyScheduledStartup(powerShell, bundle, profile, origin, cert) {
  const scheduler = path.join(bundle, 'office-task.ps1');
  const args = ['-NoProfile', '-File', scheduler, '-ConfigPath', profile];
  const invoke = action => execFileSync(powerShell, [...args, '-Action', action],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  const registration = invoke('Register');
  const task = /Registered (FinAgent Office [A-F0-9]{16})/.exec(registration)?.[1];
  assert.ok(task, registration);
  try {
    invoke('Start');
    let ready = false;
    const deadline = Date.now() + 20000;
    while (!ready && Date.now() < deadline) {
      ready = await new Promise(resolve => {
        const request = https.get(origin + '/api/v1/health', { ca: cert, timeout: 1000 }, response => {
          response.resume();
          resolve(response.statusCode === 200);
        });
        request.once('timeout', () => request.destroy());
        request.once('error', () => resolve(false));
      });
      if (!ready) await delay(250);
    }
    assert.ok(ready, 'The scheduled office host did not become ready over HTTPS');
    assert.match(invoke('Status'), /Office host process/);
    invoke('Stop');
    assert.match(invoke('Status'), /Office host stopped/);
    console.log('Windows Task Scheduler registered, started, and gracefully stopped the packaged office host.');
  } finally {
    // The task name is generated from the disposable profile and restricted above.
    execFileSync(powerShell, ['-NoProfile', '-Command',
      "$ErrorActionPreference='Stop'; $task = Get-ScheduledTask -TaskName '" + task + "'; " +
      "try { if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task } } " +
      "finally { Unregister-ScheduledTask -InputObject $task -Confirm:$false }"],
    { windowsHide: true, timeout: 10000 });
  }
}

test('office join only accepts a private HTTPS origin and complete certificate fingerprints', () => {
  assert.equal(privateOfficeOrigin('https://192.168.1.25:3443').origin, 'https://192.168.1.25:3443'); // portability-fixture: Pure private-origin parser assertion.
  for (const url of ['http://192.168.1.25', 'https://example.com', 'https://8.8.8.8',
    'https://user@192.168.1.25', 'https://192.168.1.25/path']) assert.throws(() => privateOfficeOrigin(url));
  assert.throws(() => validateCertificatePin('AA:BB'));
});

const openssl = findOpenSsl(process.env.FINAGENT_TEST_OPENSSL);
test('office entry point serves the existing authenticated API over TLS and rejects other origins',
  { timeout: 90000, skip: !openssl && 'OpenSSL unavailable. Set FINAGENT_TEST_OPENSSL to an installed executable.' }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'finagent-office-tls-'));
  let devices;
  t.after(async () => {
    devices?.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const certFile = path.join(directory, 'certificate.pem');
  const keyFile = path.join(directory, 'key.pem');
  const bindIp = process.env.FINAGENT_TEST_OFFICE_LAN_IP || '127.0.0.1';
  const wrongIp = bindIp === '127.0.0.1' ? '192.168.1.25' : '127.0.0.1';
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj',
    '/CN=FinAgent Office Test', '-addext', 'subjectAltName=IP:' + bindIp, '-keyout', keyFile, '-out', certFile],
  { windowsHide: true, stdio: 'ignore' });
  const cert = await fs.readFile(certFile);
  const pinned = inspectOfficeCertificate(cert, bindIp).fingerprint256;
  assert.throws(() => inspectOfficeCertificate(cert, wrongIp), /exact office IP/);
  assert.throws(() => inspectOfficeCertificate(cert, bindIp, Date.parse(inspectOfficeCertificate(cert, bindIp).validTo)),
    /outside its validity period/);
  const address = privateOfficeOrigin('https://' + bindIp);
  const certificate = { hostname: address.hostname, certificate: { data: cert } };
  assert.equal(matchesOfficeCertificate(certificate, address, pinned), true);
  assert.equal(matchesOfficeCertificate(certificate, address, '00:'.repeat(31) + '00'), false);
  assert.equal(matchesOfficeCertificate({ ...certificate, hostname: wrongIp }, address, pinned), false);

  const reservation = net.createServer().listen(0, bindIp);
  await once(reservation, 'listening');
  const origin = 'https://' + bindIp + ':' + reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const key = provisionOfficeUser(officeDatabasePath(directory), {
    tenant: 'office-tls', userId: 'reviewer', role: 'ca', admin: true, clients: ['29AAAAA0000A1Z5'],
  });
  devices = createOfficeDevices(officeDatabasePath(directory));
  const expiredCode = devices.issue('Expired workstation', Date.now() - 700_000);
  const pairingCode = devices.issue('Reviewer workstation');
  const verifyBrowser = process.env.FINAGENT_TEST_OFFICE_BROWSER === '1';
  const verifyHandoff = process.env.FINAGENT_TEST_OFFICE_HANDOFF === '1';
  const preparerKey = verifyHandoff && provisionOfficeUser(officeDatabasePath(directory), {
    tenant: 'office-tls', userId: 'preparer', role: 'associate', clients: ['29AAAAA0000A1Z5'],
  });
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(name)));
  const requestedBundle = process.env.FINAGENT_TEST_HOST_BUNDLE;
  const bundle = process.platform === 'win32' && requestedBundle && existsSync(requestedBundle) ? requestedBundle : undefined;
  if (requestedBundle && !bundle) {
    await t.test('Packaged Windows office host', { skip: 'An extracted Windows office host is unavailable.' }, () => {});
  }
  const verifyTask = process.env.FINAGENT_TEST_OFFICE_TASK === '1';
  const verifyLiveTask = process.env.FINAGENT_TEST_OFFICE_TASK_LIVE === '1';
  const powerShell = bundle && (verifyTask || verifyLiveTask) ? findWindowsPowerShell() : undefined;
  const powerShellSkip = !powerShell && 'Windows PowerShell and an extracted office host are required.';
  if (!bundle && (verifyTask || verifyLiveTask)) {
    await t.test('Office Task Scheduler', { skip: powerShellSkip }, () => {});
  }
  const env = {
    ...environment, AUTH_MODE: 'office', DECISIONFORGE_TENANT: 'office-tls', DECISIONFORGE_DATA_DIR: directory,
    DECISIONFORGE_OFFICE_ORIGIN: origin, DECISIONFORGE_OFFICE_KEY: keyFile, DECISIONFORGE_OFFICE_CERT: certFile,
    DECISIONFORGE_PYTHON: process.env.DECISIONFORGE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    DECISIONFORGE_SERVE_WEB: verifyBrowser || verifyHandoff ? 'true' : 'false',
    FINAGENT_OFFICE_CONFIG: path.join(directory, 'host.json'),
  };
  const node = bundle ? path.join(bundle, 'runtime/node/node.exe') : process.execPath;
  const launcher = bundle && path.join(bundle, 'app/scripts/office-host.cjs');
  if (bundle) {
    execFileSync(node, [launcher, 'configure', 'office-tls', directory, origin, certFile, keyFile], { env });
    const tls = execFileSync(node, [launcher, 'certificate'], { env, encoding: 'utf8' });
    assert.ok(tls.includes('Certificate SHA-256: ' + pinned));
    assert.ok(tls.includes('Certificate expires (UTC): ' + new Date(inspectOfficeCertificate(cert, bindIp).validTo).toISOString()));
    if (verifyTask) {
      await t.test('Windows startup task definition', { skip: powerShellSkip }, () => {
        const scheduler = path.join(bundle, 'office-task.ps1');
        const settings = execFileSync(powerShell,
          ['-NoProfile', '-File', scheduler, '-Action', 'Inspect', '-ConfigPath', env.FINAGENT_OFFICE_CONFIG],
          { encoding: 'utf8' });
        assert.deepEqual(JSON.parse(settings), { DisallowStartIfOnBatteries: false, StopIfGoingOnBatteries: false });
        const definition = execFileSync(powerShell,
          ['-NoProfile', '-File', scheduler, '-Action', 'Register', '-ConfigPath', env.FINAGENT_OFFICE_CONFIG, '-WhatIf'],
          { encoding: 'utf8' });
        assert.match(definition, /What if:.*Register startup task/);
        console.log('Startup definition allows running on battery and keeps running when AC power drops.');
        console.log('Windows Task Scheduler generated the office startup definition without registering it.');
      });
    }
    const recoveryInput = 'fixture-only packaged recovery phrase\n';
    const backup = path.join(directory, 'before-start.finagent-backup');
    const restored = path.join(directory, 'restored-office');
    assert.match(execFileSync(node, [launcher, 'backup', backup], { env, encoding: 'utf8', input: recoveryInput }),
      /Encrypted 1 office state files/);
    const newHost = { ...env, FINAGENT_OFFICE_CONFIG: path.join(directory, 'not-configured.json') };
    assert.match(execFileSync(node, [launcher, 'restore', backup, restored],
      { env: newHost, encoding: 'utf8', input: recoveryInput }), /Restored 1 office state files/);
    const python = path.join(bundle, 'runtime/python/python.exe');
    const workbook = path.join(directory, 'register.xlsx');
    execFileSync(python, ['-c',
      "import openpyxl,sys; book=openpyxl.Workbook(); book.active.append(['Invoice','ITC']); book.active.append(['SAMPLE-1',180]); book.save(sys.argv[1])",
      workbook], { env });
    const result = JSON.parse(execFileSync(python, [path.join(bundle, 'app/pipeline/import_worker.py'), 'workbook', workbook],
      { env, encoding: 'utf8' }));
    assert.ok(result.data);
    assert.match(JSON.stringify(result.data), /SAMPLE-1/);
    const occupiedPort = net.createServer().listen(Number(new URL(origin).port), bindIp);
    await once(occupiedPort, 'listening');
    try {
      assert.throws(() => execFileSync(node, [launcher, 'background', env.FINAGENT_OFFICE_CONFIG],
        { env, stdio: 'pipe', timeout: 15000 }), error => error.status === 1 && /EADDRINUSE/.test(String(error.stderr)));
      const status = execFileSync(node, [launcher, 'status'], { env, encoding: 'utf8' });
      assert.match(status, /Office host stopped/);
      assert.match(status, /Last startup failed at .*HTTPS listener \(configured address is already in use\)/);
      console.log('An occupied HTTPS port failed startup and the stopped host reported the last startup failure.');
    } finally {
      await new Promise(resolve => occupiedPort.close(resolve));
    }
    if (verifyLiveTask) {
      await t.test('Start and stop the real Windows startup task', { skip: powerShellSkip }, async () => {
        await verifyScheduledStartup(powerShell, bundle, env.FINAGENT_OFFICE_CONFIG, origin, cert);
      });
    }
  }
  function startHost(profile, expectedPin = pinned) {
    const child = spawn(node, bundle ? [launcher, 'background', profile.FINAGENT_OFFICE_CONFIG] : ['server.js'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: profile,
    });
    const ended = once(child, 'exit');
    child.stderr.resume();
    let printed = '';
    const ready = Promise.race([
      new Promise(resolve => child.stdout.on('data', chunk => {
        printed = (printed + chunk).slice(-8192);
        if (printed.includes('Certificate SHA-256: ' + expectedPin) && printed.includes('Certificate expires (UTC): ')) resolve();
      })),
      ended.then(([exitCode]) => { throw new Error('Office host stopped before TLS was ready: ' + exitCode); }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Office host startup timed out.')), 10000).unref()),
    ]);
    return { child, ended, ready };
  }
  const { child, ended, ready } = startHost(env);
  let handoff;
  try {
    await ready;
    const staffExe = process.env.FINAGENT_TEST_STAFF_EXE;
    if (staffExe) {
      const skip = (process.platform !== 'win32' || !existsSync(staffExe)) && 'The installed Windows staff launcher is unavailable.';
      await t.test('Packaged staff launcher enforces the office certificate pin', { skip }, async () => {
        const smoke = pin => runExecutable(path.resolve(staffExe), [
          '--smoke', '--join=' + origin, '--pin=' + pin, '--enable-logging=stderr',
        ], { timeout: 15000, windowsHide: true });
        await assert.rejects(smoke('00:'.repeat(31) + '00'), error => {
          assert.equal(error.code, 1, error.stderr);
          assert.match(error.stderr, /ERR_(?:FAILED|CERT_[A-Z_]+).*\/office\/pair/);
          return true;
        });
        const { stdout, stderr } = await smoke(pinned);
        assert.match(stdout + stderr, /rendered the pinned office setup/);
        console.log('Installed staff executable rejected a wrong fingerprint and rendered the pairing form with the correct fingerprint.');
      });
    }
    if (bundle) {
      assert.throws(() => execFileSync(node, [launcher, 'backup', path.join(directory, 'online-backup')], { env }),
        /Stop the host before backing up/);
      console.log('Packaged host verified: encrypted backup and recovery, bundled workbook worker, and active-host backup lock.');
    }
    async function request(headers = {}, ca = cert, endpoint = '/api/v1/session', bodyText) {
      return new Promise((resolve, reject) => {
        const req = https.request(origin + endpoint, {
          ca, method: bodyText ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + key, ...headers },
        }, response => {
          const chunks = [];
          const localAddress = response.socket.localAddress;
          response.on('data', chunk => chunks.push(chunk));
          response.on('end', () => {
            const body = Buffer.concat(chunks);
            const type = response.headers['content-type'];
            resolve({
              status: response.statusCode, headers: response.headers, localAddress,
              body: type?.includes('application/json') ? JSON.parse(body.toString()) :
                type === 'application/octet-stream' ? body : body.toString(),
            });
          });
        });
        req.on('error', reject);
        req.end(bodyText);
      });
    }
    assert.equal((await request()).body.code, 'DEVICE_PAIRING_REQUIRED');
    const page = await request({}, cert, '/office/pair');
    assert.match(page.body, /Pair this device/);
    const pair = code => request({ Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
      cert, '/office/pair', 'code=' + code);
    assert.equal((await pair(expiredCode)).status, 400);
    const paired = await pair(pairingCode);
    assert.equal(paired.status, 303);
    const [setCookie] = paired.headers['set-cookie'];
    assert.match(setCookie, /HttpOnly; Secure; SameSite=Strict/i);
    assert.equal((await pair(pairingCode)).status, 400);
    const cookie = setCookie.split(';')[0];
    const session = await request({ Origin: origin, Cookie: cookie });
    assert.equal(session.status, 200);
    assert.equal(session.localAddress, bindIp);
    assert.equal(session.body.user_id, 'reviewer');
    assert.equal(session.body.mode, 'office');
    assert.equal(session.body.bigquery_available, false);
    const localHeaders = { Cookie: cookie };
    const localLedger = await request(localHeaders, cert, '/api/v1/reconciliation');
    assert.equal(localLedger.status, 200);
    assert.equal(localLedger.body.source, 'imported_locally');
    const localQuality = await request(localHeaders, cert, '/api/v1/data-quality');
    assert.equal(localQuality.status, 200);
    assert.deepEqual(localQuality.body, { data: [], coverage: 'local_only' });
    const localExport = await request(localHeaders, cert, '/api/v1/exports?type=ledger');
    assert.equal(localExport.status, 200);
    for (const route of ['/api/reconciliation', '/api/v1/reconciliation', '/api/v1/analytics/trend']) {
      const cloud = await request(localHeaders, cert, route + '?source=bigquery');
      assert.equal(cloud.status, 503);
      assert.equal(cloud.body.code, 'DATA_SOURCE_UNAVAILABLE');
      assert.match(cloud.body.error, /disabled in the private office/);
    }
    console.log('Private office defaults reconciliation, quality and export to local data and rejects explicit cloud reads.');
    assert.equal((await request({ Origin: 'https://' + wrongIp })).status, 403);
    assert.equal((await request({ Host: wrongIp })).status, 403);
    await assert.rejects(request({}, []), /self-signed certificate/i);
    assert.equal(devices.revoke(devices.list()[0].id), true);
    assert.equal((await request({ Cookie: cookie })).body.code, 'DEVICE_PAIRING_REQUIRED');
    if (verifyBrowser || verifyHandoff) {
      await t.test('Private office browser pairing and workflow', { skip: chromeSkip }, async () => {
        const puppeteer = require('puppeteer-core');
        const spki = inspectOfficeCertificate(cert, address.hostname).publicKey.export({ type: 'spki', format: 'der' });
        const browser = await puppeteer.launch({
          executablePath: chromePath,
          args: ['--no-sandbox', '--no-proxy-server',
            '--ignore-certificate-errors-spki-list=' + createHash('sha256').update(spki).digest('base64')],
        });
        try {
          const externalRequests = new Set();
          async function signIn(accessKey, label) {
            const context = await browser.createBrowserContext();
            const page = await context.newPage();
            await page.setRequestInterception(true);
            page.on('request', request => {
              const url = new URL(request.url());
              if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
                externalRequests.add(url.origin);
                return request.abort('blockedbyclient');
              }
              return request.continue();
            });
            await page.goto(origin + '/office/pair');
            await page.type('#pairing-code', devices.issue(label));
            const [navigation] = await Promise.all([page.waitForNavigation(), page.click('button')]);
            assert.equal(new URL(page.url()).pathname, '/sign-in',
              'Pairing navigation ended at HTTP ' + navigation.status() + ' with origin ' +
              String(navigation.request().headers().origin));
            await page.waitForSelector('input[type=password]', { timeout: 8000 });
            await page.type('input[type=password]', accessKey);
            await page.click('button[type=submit]');
            await page.waitForFunction(() => location.hash.startsWith('#/dashboard'), { timeout: 8000 });
            return page;
          }
          const page = await signIn(key, 'Reviewer browser workstation');
          await page.waitForFunction(() => document.body.innerText.includes('Private office · Local data only'));
          const session = await page.evaluate(async () => {
            const token = sessionStorage.getItem('decisionforge_session_token');
            if (!token) return null;
            const response = await fetch('/api/v1/session', { headers: { Authorization: 'Bearer ' + token } });
            return response.json();
          });
          assert.equal(session?.user_id, 'reviewer');
          console.log('Browser verified: pairing form → named staff sign-in → dashboard.');
          if (verifyHandoff) {
            const preparer = await signIn(preparerKey, 'Associate browser workstation');
            handoff = await require('./office-close-handoff.cjs').exerciseHandoff(preparer, page);
            if (bindIp !== '127.0.0.1') console.log('Two-role import completed over the host private network interface.');
          }
          assert.deepEqual([...externalRequests], [], 'The office workflow must not request external browser resources');
          console.log('Office browser sessions made no external HTTP requests with non-host traffic blocked.');
        } finally {
          await browser.close();
        }
      });
    }
    if (bundle) {
      const status = execFileSync(node, [launcher, 'status'], { env, encoding: 'utf8' });
      assert.match(status, /Office host process/);
      assert.match(status, /Last startup completed at/);
      assert.match(execFileSync(node, [launcher, 'stop'], { env, encoding: 'utf8' }), /Office host stopped/);
      assert.equal((await ended)[0], 0);
      assert.match(execFileSync(node, [launcher, 'status'], { env, encoding: 'utf8' }), /Office host stopped/);
      console.log('Packaged host verified: background command and graceful local shutdown.');
      if (handoff) {
        const input = 'fixture-only signed pack recovery phrase\n';
        const backup = path.join(directory, 'signed-office.finagent-backup');
        const recovered = path.join(directory, 'signed-office-recovered');
        const restoredProfile = { ...env, FINAGENT_OFFICE_CONFIG: path.join(directory, 'signed-office-profile.json') };
        execFileSync(node, [launcher, 'backup', backup], { env, input });
        execFileSync(node, [launcher, 'restore', backup, recovered], { env: restoredProfile, input });
        execFileSync(node, [launcher, 'configure', 'office-tls', recovered, origin, certFile, keyFile], { env: restoredProfile });
        const restoredKey = execFileSync(node, [launcher, 'users', 'rotate', 'reviewer'],
          { env: restoredProfile, encoding: 'utf8' }).trim();
        const restoredInvite = execFileSync(node, [launcher, 'users', 'pair-code', 'Recovered reviewer'],
          { env: restoredProfile, encoding: 'utf8' }).trim();
        const restoredHost = startHost(restoredProfile);
        try {
          await restoredHost.ready;
          const newPair = await pair(restoredInvite);
          assert.equal(newPair.status, 303);
          const restoredCookie = newPair.headers['set-cookie'][0].split(';')[0];
          assert.equal((await request({ Cookie: restoredCookie })).status, 401);
          const record = await request({
            Cookie: restoredCookie, Authorization: 'Bearer ' + restoredKey,
          }, cert, '/api/v1' + handoff.packRoute + '/' + handoff.receipt.version);
          assert.equal(record.status, 200);
          assert.deepEqual(record.body, handoff.exported);
          const original = await request({ Cookie: restoredCookie, Authorization: 'Bearer ' + restoredKey }, cert,
            '/api/v1/imports/' + handoff.sourceId + '/source?client_gstin=29AAAAA0000A1Z5');
          assert.equal(original.status, 200);
          assert.deepEqual(original.body, Buffer.from(handoff.sourceBytes));
          assert.equal(original.headers['x-source-sha256'], handoff.sourceSha);
          assert.match(execFileSync(node, [launcher, 'stop'], { env: restoredProfile, encoding: 'utf8' }), /Office host stopped/);
          assert.equal((await restoredHost.ended)[0], 0);
          console.log('Encrypted recovery on a separate office data directory returned the original signed pack unchanged.');
        } finally {
          if (restoredHost.child.exitCode === null && restoredHost.child.signalCode === null) restoredHost.child.kill();
          await restoredHost.ended;
        }
      }
      const replacementCert = path.join(directory, 'replacement-cert.pem');
      const replacementKey = path.join(directory, 'replacement-key.pem');
      execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj',
        '/CN=FinAgent Replacement Office Test', '-addext', 'subjectAltName=IP:' + bindIp,
        '-keyout', replacementKey, '-out', replacementCert], { windowsHide: true, stdio: 'ignore' });
      const renewedCertificate = await fs.readFile(replacementCert);
      const renewedPin = inspectOfficeCertificate(renewedCertificate, bindIp).fingerprint256;
      const renewal = execFileSync(node, [launcher, 'certificate', replacementCert, replacementKey],
        { env, encoding: 'utf8' });
      assert.ok(renewal.includes('Certificate SHA-256: ' + renewedPin));
      assert.throws(() => execFileSync(node, [launcher, 'certificate', replacementCert, keyFile],
        { env, stdio: 'pipe' }), /TLS key does not match/);
      assert.ok(execFileSync(node, [launcher, 'certificate'], { env, encoding: 'utf8' }).includes(pinned));
      await fs.copyFile(replacementCert, certFile);
      await fs.copyFile(replacementKey, keyFile);
      const renewed = startHost(env, renewedPin);
      try {
        await renewed.ready;
        await assert.rejects(request({}, cert, '/api/v1/health'), /self-signed certificate/i);
        assert.equal((await request({}, renewedCertificate, '/api/v1/health')).status, 200);
        const freshPair = await request({ Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
          renewedCertificate, '/office/pair', 'code=' + devices.issue('Renewed certificate workstation'));
        assert.equal(freshPair.status, 303);
        const freshCookie = freshPair.headers['set-cookie'][0].split(';')[0];
        assert.equal((await request({ Cookie: freshCookie }, renewedCertificate)).body.user_id, 'reviewer');
        if (handoff) {
          const signed = await request({ Cookie: freshCookie }, renewedCertificate,
            '/api/v1' + handoff.packRoute + '/' + handoff.receipt.version);
          assert.equal(signed.status, 200);
          assert.deepEqual(signed.body, handoff.exported);
        }
        execFileSync(node, [launcher, 'stop'], { env });
        assert.equal((await renewed.ended)[0], 0);
        console.log('Certificate renewal verified: preflight rejected the wrong key, old trust failed, and new trust paired and authenticated.');
      } finally {
        if (renewed.child.exitCode === null && renewed.child.signalCode === null) renewed.child.kill();
        await renewed.ended;
      }
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await ended;
  }
});
