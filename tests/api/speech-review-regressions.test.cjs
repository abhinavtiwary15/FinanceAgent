const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const http = require('node:http');
const { test } = require('node:test');
const { createApp } = require('../../server/app');
const { createSpeechService, validateAudioFile } = require('../../server/services/speech/stt-service');

function pcmWave() {
  const bytes = Buffer.alloc(44 + 320);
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
  bytes.writeUInt32LE(320, 40);
  return bytes;
}

function audio(buffer = pcmWave(), originalname = 'fixture.wav') {
  return { buffer, originalname, mimetype: 'audio/wav' };
}

async function scratch(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-review-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('speech review: WAV admission checks the payload and extension', () => {
  assert.equal(validateAudioFile(audio()), '.wav');
  assert.throws(() => validateAudioFile(audio(pcmWave().subarray(0, 44))), { status: 415 });
  assert.throws(() => validateAudioFile(audio(pcmWave(), 'fixture.txt')), { status: 415 });
});

test('speech review: staged audio stays in memory when transcription fails', async t => {
  const tempRoot = await scratch(t);
  let workerInput;
  const service = createSpeechService({
    tempRoot,
    useTempFile: true,
    runTranscriber: async input => {
      workerInput = input;
      throw new Error('synthetic failure');
    },
  });
  const file = audio();
  await assert.rejects(service.transcribe({ file }), /synthetic failure/);
  assert.deepEqual(workerInput.audioBuffer, file.buffer);
  assert.equal(Object.hasOwn(workerInput, 'audioPath'), false);
  assert.deepEqual(await fs.readdir(tempRoot), []);
});

test('speech review: empty and partial models are unavailable without an egress assertion', async t => {
  const modelDir = await scratch(t);
  const service = createSpeechService({ modelDir });
  const empty = await service.getStatus();
  assert.equal(empty.ready, false);
  assert.equal(empty.model_files_valid, false);
  await fs.writeFile(path.join(modelDir, 'config.json'), '{}');
  const partial = await service.getStatus();
  assert.equal(partial.ready, false);
  assert.equal(partial.model_files_valid, false);
  assert.equal(Object.hasOwn(partial, 'runtime_network_calls'), false);
  assert.equal(partial.native_egress_verified, false);
  assert.ok(!JSON.stringify(partial).includes(modelDir));
});

test('speech review: open mode rejects malformed multipart before it reaches Multer', async t => {
  const dataDir = await scratch(t);
  const previousEnv = process.env;
  process.env = {
    ...Object.fromEntries(Object.entries(previousEnv).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|USERPROFILE)$/i.test(key))),
    AUTH_MODE: 'open',
    DECISIONFORGE_DATA_DIR: dataDir,
  };
  t.after(() => { process.env = previousEnv; });
  let called = false;
  const app = createApp({
    skipAutoSeed: true,
    speechService: createSpeechService({
      runTranscriber: async () => { called = true; return { text: 'synthetic' }; },
    }),
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    app.locals.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/speech';
  const status = await fetch(url + '/status');
  const malformed = await fetch(url + '/transcribe', {
    method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, body: 'synthetic',
  });
  assert.equal(status.status, 401);
  assert.equal(malformed.status, 401);
  assert.equal(called, false);
});

test('speech review: worker admission recovers after queued work and overload', async () => {
  let releaseFirst;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const firstMayFinish = new Promise(resolve => { releaseFirst = resolve; });
  let invocations = 0;
  const service = createSpeechService({
    maxConcurrent: 1,
    maxQueue: 1,
    runTranscriber: async () => {
      if (++invocations === 1) {
        entered();
        await firstMayFinish;
      }
      return { text: 'synthetic', language: 'en' };
    },
  });
  const invoke = () => service.transcribe({ file: audio() });
  const active = invoke();
  await started;
  const queued = invoke();
  try {
    const status = await service.getStatus();
    assert.equal(status.inflight, 1);
    assert.equal(status.queued, 1);
    await assert.rejects(invoke(), { status: 429, retryAfterSeconds: 5 });
  } finally {
    releaseFirst();
    await Promise.all([active, queued]);
  }
  assert.equal((await invoke()).draft_only, true);
  assert.equal(invocations, 3);
});

test('speech review: office roles, revoked keys, and transport limits reach the expected boundary', { timeout: 10000 }, async t => {
  const { officeDatabasePath, provisionOfficeUser, manageOfficeUser } = require('../../server/auth/providers/office');
  const dataDir = await scratch(t);
  const otherDir = await scratch(t);
  const tenant = 'speech-review';
  const provision = (dir, userId, role, tenantId = tenant) =>
    provisionOfficeUser(officeDatabasePath(dir), { tenant: tenantId, userId, role, admin: role === 'ca', clients: [] });
  const ca = provision(dataDir, 'review-ca', 'ca');
  const associate = provision(dataDir, 'review-associate', 'associate');
  const revoked = provision(dataDir, 'review-revoked', 'associate');
  const outsider = provision(otherDir, 'review-outsider', 'ca', 'other-office');
  manageOfficeUser(officeDatabasePath(dataDir), 'review-revoked', 'disable');

  const previousEnv = process.env;
  process.env = {
    ...Object.fromEntries(Object.entries(previousEnv).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|USERPROFILE)$/i.test(key))),
    AUTH_MODE: 'office',
    DECISIONFORGE_TENANT: tenant,
    DECISIONFORGE_DATA_DIR: dataDir,
  };
  t.after(() => { process.env = previousEnv; });
  let invoked = 0;
  let firstStarted;
  let abortObserved;
  const active = new Promise(resolve => { firstStarted = resolve; });
  const aborted = new Promise(resolve => { abortObserved = resolve; });
  const service = createSpeechService({
    maxConcurrent: 1,
    maxQueue: 1,
    runTranscriber: async ({ signal }) => {
      if (++invoked === 3) {
        await new Promise(resolve => {
          signal.addEventListener('abort', () => { abortObserved(); resolve(); }, { once: true });
          firstStarted();
        });
      }
      return { text: 'approve and send', duration_seconds: 0.01 };
    },
  });
  const app = createApp({ skipAutoSeed: true, speechService: service });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    app.locals.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/speech/transcribe';
  const send = (credential, bytes, language = 'en', signal) => {
    const body = new FormData();
    body.append('audio', new Blob([bytes], { type: 'audio/wav' }), 'fixture.wav');
    body.append('language', language);
    const headers = credential ? { Authorization: 'Bearer ' + credential } : {};
    return fetch(url, { method: 'POST', body, headers, signal });
  };
  for (const key of [null, outsider, revoked]) {
    assert.equal((await send(key, Buffer.alloc(0))).status, 401);
  }
  assert.equal((await send(associate, pcmWave(), 'approve and send')).status, 400);
  assert.equal((await send(associate, Buffer.alloc(0))).status, 400);
  assert.equal((await send(associate, Buffer.alloc(4 * 1024 * 1024 + 1))).status, 413);
  assert.equal(invoked, 0);
  for (const key of [associate, ca]) {
    const response = await send(key, pcmWave());
    assert.equal(response.status, 200);
    assert.equal((await response.json()).draft_only, true);
  }
  assert.equal(invoked, 2);

  const partialArrived = once(server, 'request');
  const partial = http.request(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + associate,
      'Content-Type': 'multipart/form-data; boundary=review',
    },
  });
  partial.on('error', () => {});
  partial.write('--review\r\nContent-Disposition: form-data; name="audio"; filename="fixture.wav"\r\n\r\n');
  const [incoming] = await partialArrived;
  const partialClosed = new Promise(resolve => incoming.once('close', resolve));
  partial.destroy();
  await partialClosed;
  assert.equal(invoked, 2);

  const controller = new AbortController();
  t.after(() => controller.abort());
  const cancelled = send(associate, pcmWave(), 'en', controller.signal).catch(error => error.name);
  await active;
  const queued = send(associate, pcmWave());
  const deadline = Date.now() + 3000;
  while ((await service.getStatus()).queued !== 1 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  try {
    assert.equal((await service.getStatus()).queued, 1);
    const denied = await send(associate, pcmWave());
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get('retry-after'), '5');
  } finally {
    controller.abort();
    assert.equal(await cancelled, 'AbortError');
    await aborted;
    assert.equal((await queued).status, 200);
  }
  assert.equal((await send(ca, pcmWave())).status, 200);
  assert.equal(invoked, 5);
});

test('speech review: malformed WebM and Ogg containers fail before dispatch', () => {
  const webm = Buffer.alloc(32);
  webm.set([0x1a, 0x45, 0xdf, 0xa3, 0xff, 0x18, 0x53, 0x80, 0x67]);
  const ogg = Buffer.alloc(28);
  ogg.write('OggS');
  ogg[26] = 1;
  ogg[27] = 255;
  for (const [type, buffer] of [['webm', webm], ['ogg', ogg]]) {
    assert.throws(() => validateAudioFile({
      buffer, originalname: 'fixture.' + type, mimetype: 'audio/' + type,
    }), { status: 415 });
  }
});

test('speech review: directories named as model files are rejected', async t => {
  const modelDir = await scratch(t);
  const service = createSpeechService({ modelDir });
  for (const name of ['model.bin', 'config.json', 'tokenizer.json']) {
    await fs.mkdir(path.join(modelDir, name));
  }
  const status = await service.getStatus();
  assert.equal(status.model_files_valid, false);
  assert.equal(status.python_dependency_available, false);
  await fs.rm(path.join(modelDir, 'model.bin'), { recursive: true });
  await fs.writeFile(path.join(modelDir, 'model.bin'), 'synthetic');
  assert.match((await service.getStatus()).reason, /config\.json/);
});

test('speech review: concurrent cold readiness shares its dependency probe and invalidates config', async t => {
  const cp = require('node:child_process');
  const id = require.resolve('../../server/services/speech/stt-service');
  const loaded = require.cache[id];
  const executables = [];
  const env = ['FINAGENT_SPEECH_ENABLED', 'FINAGENT_WHISPER_MODEL_DIR', 'DECISIONFORGE_PYTHON'];
  const saved = env.map(key => process.env[key]);
  t.after(() => {
    env.forEach((key, index) => {
      if (saved[index] === undefined) delete process.env[key];
      else process.env[key] = saved[index];
    });
    require.cache[id] = loaded;
  });
  for (const key of env) delete process.env[key];
  const realExec = cp.execFile;
  t.after(() => { cp.execFile = realExec; });
  cp.execFile = (exe, _args, _options, done) => {
    executables.push(exe);
    setImmediate(() => done(null, ''));
  };
  delete require.cache[id];
  const isolated = require(id).createSpeechService;
  const modelDir = await scratch(t);
  assert.equal((await isolated({ modelDir }).getStatus()).ready, false);
  for (const name of ['model.bin', 'config.json', 'tokenizer.json']) {
    await fs.writeFile(path.join(modelDir, name), 'synthetic');
  }
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  process.env.DECISIONFORGE_PYTHON = 'synthetic-python-one';
  const service = isolated({ modelDir });
  assert.equal((await isolated({ modelDir, enabled: false }).getStatus()).ready, false);
  assert.deepEqual(executables, []);
  const responses = await Promise.all(Array.from({ length: 6 }, () => service.getStatus()));
  assert.ok(responses.every(status => status.ready));
  await service.getStatus();
  assert.deepEqual(executables, ['synthetic-python-one']);
  now += 10_001;
  await service.getStatus();
  assert.deepEqual(executables, ['synthetic-python-one', 'synthetic-python-one']);
  process.env.DECISIONFORGE_PYTHON = 'synthetic-python-two';
  await service.getStatus();
  assert.deepEqual(executables, ['synthetic-python-one', 'synthetic-python-one', 'synthetic-python-two']);
  console.log('Cold readiness shared one probe; cache expiry and the interpreter change each triggered one refresh.');
});
