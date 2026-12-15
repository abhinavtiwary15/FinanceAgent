const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

const { createApp } = require('../../server/app');
const { officeDatabasePath, provisionOfficeUser } = require('../../server/auth/providers/office');
const { createSpeechService, killProcessTree } = require('../../server/services/speech/stt-service');

function validWave(bytesLen = 320) {
  const bytes = Buffer.alloc(44 + bytesLen);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytesLen, 40);
  return bytes;
}

async function makeOfficeServer(t, service) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-adv-rev-'));
  const tenant = 'adv-review';
  const token = provisionOfficeUser(officeDatabasePath(dataDir), {
    tenant, userId: 'rev-user', role: 'ca', admin: true, clients: [],
  });
  const saved = {
    AUTH_MODE: process.env.AUTH_MODE,
    DEMO_MODE: process.env.DEMO_MODE,
    DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
    DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
  };
  Object.assign(process.env, {
    AUTH_MODE: 'office',
    DEMO_MODE: 'false',
    DECISIONFORGE_TENANT: tenant,
    DECISIONFORGE_DATA_DIR: dataDir,
  });
  const app = createApp({ skipAutoSeed: true, speechService: service });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    app.locals.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return {
    base: 'http://127.0.0.1:' + server.address().port + '/api/v1/speech',
    token,
  };
}

test('adversarial: huge upload (>4 MiB) is rejected with 413 before worker dispatch', async t => {
  let invoked = 0;
  const service = createSpeechService({
    runTranscriber: async () => { invoked++; return { text: 'ok' }; },
  });
  const { base, token } = await makeOfficeServer(t, service);
  const body = new FormData();
  body.append('audio', new Blob([Buffer.alloc(4 * 1024 * 1024 + 1024)], { type: 'audio/wav' }), 'huge.wav');
  const res = await fetch(base + '/transcribe', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body,
  });
  assert.equal(res.status, 413);
  assert.equal(invoked, 0);
});

test('adversarial: 6 concurrent requests enforce 2+2 cap with 429 Retry-After and recover afterward', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let entered = 0;
  let twoEntered;
  const bothActive = new Promise(resolve => { twoEntered = resolve; });
  const service = createSpeechService({
    maxConcurrent: 2,
    maxQueue: 2,
    runTranscriber: async () => {
      if (++entered <= 2) {
        if (entered === 2) twoEntered();
        await gate;
      }
      return { text: 'synthetic', language: 'en', duration_seconds: 0.1 };
    },
  });
  const { base, token } = await makeOfficeServer(t, service);
  const send = () => {
    const body = new FormData();
    body.append('audio', new Blob([validWave()], { type: 'audio/wav' }), 'ok.wav');
    return fetch(base + '/transcribe', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body,
    });
  };
  const firstTwo = [send(), send()];
  await bothActive;
  const queuedTwo = [send(), send()];
  const deadline = Date.now() + 3000;
  while ((await service.getStatus()).queued < 2 && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 10));
  }
  const extraTwo = await Promise.all([send(), send()]);
  for (const res of extraTwo) {
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '5');
  }
  release();
  const settled = await Promise.all([...firstTwo, ...queuedTwo]);
  assert.ok(settled.every(r => r.status === 200));
  const recovered = await send();
  assert.equal(recovered.status, 200);
});

test('adversarial: malformed multipart in named office session returns 400 without invoking worker', async t => {
  let invoked = 0;
  const service = createSpeechService({
    runTranscriber: async () => { invoked++; return { text: 'ok' }; },
  });
  const { base, token } = await makeOfficeServer(t, service);
  const res = await fetch(base + '/transcribe', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'multipart/form-data; boundary=broken-boundary',
    },
    body: '--not-the-boundary\r\ngarbage',
  });
  assert.equal(res.status, 400);
  assert.equal(invoked, 0);
});

test('adversarial: hostile language values are rejected with 400 INVALID_LANGUAGE without invoking worker', async t => {
  let invoked = 0;
  const service = createSpeechService({
    runTranscriber: async () => { invoked++; return { text: 'ok' }; },
  });
  const { base, token } = await makeOfficeServer(t, service);
  for (const badLang of ['en; rm -rf /', 'fr', '__proto__', 'hinglish']) {
    const body = new FormData();
    body.append('audio', new Blob([validWave()], { type: 'audio/wav' }), 'ok.wav');
    body.append('language', badLang);
    const res = await fetch(base + '/transcribe', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body,
    });
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.code, 'INVALID_LANGUAGE');
  }
  assert.equal(invoked, 0);
});

test('adversarial: client disconnect kills spawned worker and grandchild process tree', async t => {
  const pidDir = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-tree-'));
  t.after(() => fs.rm(pidDir, { recursive: true, force: true }));
  const pidFile = path.join(pidDir, 'grandchild.pid');
  let childRef;
  let grandchildReady;
  const readyPromise = new Promise(resolve => { grandchildReady = resolve; });

  const service = createSpeechService({
    runTranscriber: async ({ signal }) => new Promise((_resolve, reject) => {
      const child = spawn(process.execPath, ['-e', `
        const { spawn } = require('node:child_process');
        const fs = require('node:fs');
        const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
        console.log('READY');
        setInterval(() => {}, 1000);
      `], { detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      childRef = child;
      child.stdout.on('data', chunk => {
        if (chunk.toString().includes('READY')) grandchildReady();
      });
      signal.addEventListener('abort', () => {
        killProcessTree(child).finally(() => reject(Object.assign(new Error('aborted'), { status: 499 })));
      }, { once: true });
    }),
  });
  const { base, token } = await makeOfficeServer(t, service);
  const ac = new AbortController();
  const body = new FormData();
  body.append('audio', new Blob([validWave()], { type: 'audio/wav' }), 'ok.wav');
  const reqPromise = fetch(base + '/transcribe', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body,
    signal: ac.signal,
  }).catch(err => err.name);
  await readyPromise;
  const gcPid = Number((await fs.readFile(pidFile, 'utf8')).trim());
  assert.ok(Number.isInteger(gcPid) && gcPid > 0);
  ac.abort();
  assert.equal(await reqPromise, 'AbortError');
  const isAlive = pid => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  const killDeadline = Date.now() + 3000;
  while ((isAlive(childRef.pid) || isAlive(gcPid)) && Date.now() < killDeadline) {
    await new Promise(r => setTimeout(r, 50));
  }
  assert.equal(isAlive(childRef.pid), false, 'Worker process must be dead');
  assert.equal(isAlive(gcPid), false, 'Grandchild process must be dead');
});

test('adversarial: synthetic upload leaves zero new files or directories in temp folder', async t => {
  const isolatedTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-iso-tmp-'));
  const oldTmp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  process.env.TEMP = isolatedTmp;
  process.env.TMP = isolatedTmp;
  process.env.TMPDIR = isolatedTmp;
  t.after(async () => {
    for (const [k, v] of Object.entries(oldTmp)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(isolatedTmp, { recursive: true, force: true });
  });
  const service = createSpeechService({
    runTranscriber: async () => ({ text: 'memory only', language: 'en', duration_seconds: 0.01 }),
  });
  const { base, token } = await makeOfficeServer(t, service);
  const before = new Set(await fs.readdir(isolatedTmp));
  const body = new FormData();
  body.append('audio', new Blob([validWave()], { type: 'audio/wav' }), 'mem.wav');
  const res = await fetch(base + '/transcribe', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body,
  });
  assert.equal(res.status, 200);
  const after = await fs.readdir(isolatedTmp);
  const added = after.filter(name => !before.has(name) && !name.startsWith('speech-adv-rev-'));
  assert.deepEqual(added, []);
});
