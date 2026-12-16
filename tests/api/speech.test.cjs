const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');

const { createApp } = require('../../server/app');
const { getPythonExecutable } = require('../../server/config/env');
const { officeDatabasePath, provisionOfficeUser, manageOfficeUser } = require('../../server/auth/providers/office');
const { createSpeechService, MAX_AUDIO_BYTES, minimalChildEnv, killProcessTree } = require('../../server/services/speech/stt-service');

const exec = promisify(execFile);

function makeWavBuffer(durationSeconds = 1) {
  const sampleRate = 16000;
  const byteRate = sampleRate * 2;
  const dataSize = Math.floor(durationSeconds * byteRate);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function makeWebmBuffer() {
  // EBML DocType, streaming Segment, Cluster Timestamp and one SimpleBlock.
  return Buffer.from('1a45dfa3874282847765626d18538067ff1f43b6758ae78100a3858100008001', 'hex');
}

function makeOggBuffer() {
  const buf = Buffer.alloc(29, 0);
  buf.write('OggS', 0, 'ascii');
  buf[26] = 1;
  buf[27] = 1;
  buf[28] = 10;
  return buf;
}

test('R2/R7: memory-only transcription and structural validation', async () => {
  const memService = createSpeechService({
    runTranscriber: async ({ audioBuffer, language, ...options }) => {
      assert.ok(Buffer.isBuffer(audioBuffer));
      assert.equal(Object.hasOwn(options, 'audioPath'), false);
      return { text: 'Memory draft.', language, duration_seconds: 1 };
    },
  });
  const status = await memService.getStatus();
  assert.equal(Object.hasOwn(status, 'cleanup_errors'), false);
  const words = await memService.transcribe({
    file: { originalname: 'clip.wav', mimetype: 'audio/wav', buffer: makeWavBuffer(1) }, language: 'hi',
  });
  assert.equal(words.text, 'Memory draft.');
  assert.equal(words.language, 'hi');

  assert.equal((await memService.transcribe({ file: { originalname: 'clip.webm', mimetype: 'audio/webm', buffer: makeWebmBuffer() }, language: 'auto' })).text, 'Memory draft.');
  assert.equal((await memService.transcribe({ file: { originalname: 'clip.ogg', mimetype: 'audio/ogg', buffer: makeOggBuffer() }, language: 'auto' })).text, 'Memory draft.');

  // Unknown extension with accepted MIME -> 415
  await assert.rejects(
    () => memService.transcribe({ file: { originalname: 'evil.txt', mimetype: 'audio/wav', buffer: makeWavBuffer(1) }, language: 'en' }),
    err => err.status === 415 && err.code === 'UNSUPPORTED_AUDIO',
  );
  // Truncated WAV (header claims 32000 data bytes, buffer is only 44 bytes) -> 415
  const truncatedWav = makeWavBuffer(1).subarray(0, 44);
  await assert.rejects(
    () => memService.transcribe({ file: { originalname: 'trunc.wav', mimetype: 'audio/wav', buffer: truncatedWav }, language: 'en' }),
    err => err.status === 415 && err.code === 'INVALID_AUDIO',
  );
  // Zero-length WAV data chunk -> 415
  await assert.rejects(
    () => memService.transcribe({ file: { originalname: 'zero.wav', mimetype: 'audio/wav', buffer: makeWavBuffer(0) }, language: 'en' }),
    err => err.status === 415 && err.code === 'INVALID_AUDIO',
  );
  // Lying long WAV (>60s) -> 422
  const longHeader = makeWavBuffer(0.1);
  longHeader.writeUInt32LE(32000 * 65, 40);
  await assert.rejects(
    () => memService.transcribe({ file: { originalname: 'lying.wav', mimetype: 'audio/wav', buffer: Buffer.concat([longHeader, Buffer.alloc(32000 * 65)]) }, language: 'en' }),
    err => err.status === 422 && err.code === 'AUDIO_TOO_LONG',
  );
  // Bare 4-byte WebM -> 415
  await assert.rejects(
    () => memService.transcribe({ file: { originalname: 'stub.webm', mimetype: 'audio/webm', buffer: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]) }, language: 'en' }),
    err => err.status === 415 && err.code === 'INVALID_AUDIO',
  );
  // Truncated Ogg -> 415
  await assert.rejects(
    () => memService.transcribe({ file: { originalname: 'stub.ogg', mimetype: 'audio/ogg', buffer: Buffer.from('OggS\x00\x00\x00\x00') }, language: 'en' }),
    err => err.status === 415 && err.code === 'INVALID_AUDIO',
  );
  // Oversized -> 413
  await assert.rejects(
    () => memService.transcribe({ file: { originalname: 'big.wav', mimetype: 'audio/wav', buffer: Buffer.alloc(MAX_AUDIO_BYTES + 1) }, language: 'en' }),
    err => err.status === 413 && err.code === 'AUDIO_TOO_LARGE',
  );
});

test('R2: killProcessTree terminates worker grandchild processes on Windows/POSIX', async () => {
  const child = spawn(getPythonExecutable(), [
    '-c',
    [
      'import subprocess, sys, time',
      `grand = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])`,
      'print(grand.pid, flush=True)',
      'time.sleep(30)',
    ].join('; '),
  ], { windowsHide: true, detached: process.platform !== 'win32' });

  const grandchildPid = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', d => {
      out += d.toString();
      const pid = parseInt(out.trim(), 10);
      if (Number.isInteger(pid) && pid > 0) resolve(pid);
    });
    child.on('error', reject);
  });

  // Confirm grandchild is alive, then kill process tree.
  process.kill(grandchildPid, 0);
  await killProcessTree(child);
  await new Promise(r => setTimeout(r, 250));
  assert.throws(() => process.kill(grandchildPid, 0));
});

test('R4: readiness validates model files & python dependency, minimal env strips proxies/tokens, and python makes zero network attempts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 't013-r4-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const emptyModel = path.join(root, 'empty-model');
  await fs.mkdir(emptyModel);
  const emptySvc = createSpeechService({ modelDir: emptyModel });
  const emptyStatus = await emptySvc.getStatus();
  assert.equal(emptyStatus.ready, false);
  assert.equal(emptyStatus.model_files_valid, false);
  assert.match(emptyStatus.reason, /model\.bin/);
  assert.equal(emptyStatus.offline_flags_enforced, true);
  assert.equal(emptyStatus.native_egress_verified, false);
  assert.equal('runtime_network_calls' in emptyStatus, false);

  // Minimal child env strips proxy and secret vars.
  const prevEnv = { ...process.env };
  t.after(() => { process.env = prevEnv; });
  process.env.HTTP_PROXY = 'http://proxy.example:8080'; // portability-fixture: Stripped proxy settings; the worker never receives these addresses.
  process.env.HTTPS_PROXY = 'http://proxy.example:8443'; // portability-fixture: Stripped proxy settings; the worker never receives these addresses.
  process.env.HF_TOKEN = 'hf_secret';
  process.env.GEMINI_API_KEY = 'AIzaFakeKey';
  const childEnv = minimalChildEnv();
  assert.equal(childEnv.HTTP_PROXY, undefined);
  assert.equal(childEnv.HTTPS_PROXY, undefined);
  assert.equal(childEnv.HF_TOKEN, undefined);
  assert.equal(childEnv.GEMINI_API_KEY, undefined);
  assert.equal(childEnv.HF_HUB_OFFLINE, '1');
  assert.equal(childEnv.TRANSFORMERS_OFFLINE, '1');
  assert.equal(childEnv.HF_HUB_DISABLE_TELEMETRY, '1');

  // Python script with valid dummy model files must still make zero DNS/TCP/HTTP/subprocess calls.
  const validModel = path.join(root, 'valid-model');
  await fs.mkdir(validModel);
  await fs.writeFile(path.join(validModel, 'model.bin'), 'stub');
  await fs.writeFile(path.join(validModel, 'config.json'), '{}');
  await fs.writeFile(path.join(validModel, 'tokenizer.json'), '{}');

  const scriptPath = path.resolve(__dirname, '../../pipeline/transcribe_audio.py');
  const probe = [
    'import http.client, json, os, runpy, socket, subprocess, sys, urllib.request',
    'attempts = 0',
    'def _count(name):',
    '  def _fn(*a, **kw):',
    '    global attempts',
    '    attempts += 1',
    '    raise RuntimeError(f"NETWORK_BLOCKED:{name}")',
    '  return _fn',
    'socket.getaddrinfo = _count("dns")',
    'socket.create_connection = _count("tcp")',
    'socket.socket.connect = _count("sock_connect")',
    'urllib.request.urlopen = _count("urllib")',
    'http.client.HTTPConnection.request = _count("http")',
    'subprocess.Popen = _count("subprocess")',
    'os.system = _count("system")',
    'sys.stdin = type("S", (), {"buffer": __import__("io").BytesIO(b"RIFF" + b"\\x00" * 40)})()',
    `sys.argv = [${JSON.stringify(scriptPath)}, "--stdin", "--model-dir", ${JSON.stringify(validModel)}, "--language", "auto"]`,
    'try:',
    `  runpy.run_path(${JSON.stringify(scriptPath)}, run_name="__main__")`,
    'except SystemExit as exit:',
    '  assert exit.code == 0',
    'assert attempts == 0, f"Expected 0 attempts, got {attempts}"',
  ].join('\n');

  const { stdout } = await exec(getPythonExecutable(), ['-c', probe], {
    encoding: 'utf8',
    windowsHide: true,
    env: childEnv,
  });
  const parsed = JSON.parse(stdout.trim().split('\n')[0]);
  assert.equal(parsed.ok, false);
  assert.ok(!String(parsed.error || '').includes('NETWORK_BLOCKED'));
});

test('R1: speech routes require named office user (reject open/anonymous before multer), enforce tenant, and cap inflight + queue with 429 Retry-After', { timeout: 15000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 't013-r1-api-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const dataDir = path.join(root, 'office');
  await fs.mkdir(dataDir);

  const dbPath = officeDatabasePath(dataDir);
  const tenant = 'speech-office';
  const clientA = '29AAAAA0000A1Z5';
  const caToken = provisionOfficeUser(dbPath, { tenant, userId: 'ca-user', role: 'ca', admin: true, clients: [clientA] });
  const assocToken = provisionOfficeUser(dbPath, { tenant, userId: 'assoc-user', role: 'associate', clients: [clientA] });

  const prevEnv = { ...process.env };
  t.after(() => { process.env = prevEnv; });

  // 1. Open mode must reject anonymous access BEFORE multer parsing.
  process.env = {
    ...Object.fromEntries(Object.entries(prevEnv).filter(([k]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(k))),
    AUTH_MODE: 'open',
    DEMO_MODE: 'false',
    DECISIONFORGE_DATA_DIR: dataDir,
  };
  const openApp = createApp({
    skipAutoSeed: true,
    speechService: createSpeechService({ runTranscriber: async () => ({ text: 'should never run', language: 'en', duration_seconds: 1 }) }),
  });
  const openSrv = http.createServer(openApp);
  await new Promise(r => openSrv.listen(0, '127.0.0.1', r));
  t.after(async () => { openSrv.closeAllConnections?.(); await new Promise(r => openSrv.close(r)); openApp.locals.close?.(); });
  const openBase = `http://127.0.0.1:${openSrv.address().port}`;

  assert.equal((await fetch(`${openBase}/api/v1/speech/status`)).status, 401);
  // Even invalid multipart body is rejected with 401 before multer parses it.
  const openPost = await fetch(`${openBase}/api/v1/speech/transcribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=bad' },
    body: 'not-valid-multipart',
  });
  assert.equal(openPost.status, 401);

  // 2. Office mode: named user allowed, revoked rejected, saturation capped.
  process.env = {
    ...Object.fromEntries(Object.entries(prevEnv).filter(([k]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(k))),
    AUTH_MODE: 'office',
    DECISIONFORGE_TENANT: tenant,
    DECISIONFORGE_DATA_DIR: dataDir,
  };

  let activeWorkers = 0;
  let maxObservedWorkers = 0;
  let releaseBarrier;
  const barrier = new Promise(r => { releaseBarrier = r; });
  t.after(releaseBarrier);
  let workersArrived;
  const activeLimitReached = new Promise(resolve => { workersArrived = resolve; });

  const officeApp = createApp({
    skipAutoSeed: true,
    speechService: createSpeechService({
      maxConcurrent: 2,
      maxQueue: 2,
      runTranscriber: async ({ language }) => {
        activeWorkers++;
        maxObservedWorkers = Math.max(maxObservedWorkers, activeWorkers);
        if (activeWorkers === 2) workersArrived();
        await barrier;
        activeWorkers--;
        return { text: 'Draft text.', language, duration_seconds: 1.0 };
      },
    }),
  });
  const officeSrv = http.createServer(officeApp);
  await new Promise(r => officeSrv.listen(0, '127.0.0.1', r));
  t.after(async () => { officeSrv.closeAllConnections?.(); await new Promise(r => officeSrv.close(r)); officeApp.locals.close?.(); });
  const officeBase = `http://127.0.0.1:${officeSrv.address().port}`;

  // Saturation: 6 simultaneous requests -> max 2 workers active, 2 queued, 2 rejected with 429 + Retry-After.
  const wav = makeWavBuffer(0.2);
  const sendOne = () => {
    const f = new FormData();
    f.append('audio', new Blob([wav], { type: 'audio/wav' }), 'clip.wav');
    return fetch(`${officeBase}/api/v1/speech/transcribe?language=en`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${assocToken}` },
      body: f,
    });
  };

  let rejected = 0;
  let overflowArrived;
  const overflowReached = new Promise(resolve => { overflowArrived = resolve; });
  const responsesPending = Promise.all(Array.from({ length: 6 }, async () => {
    const response = await sendOne();
    if (response.status === 429 && ++rejected === 2) overflowArrived();
    return response;
  }));
  // Allow the workers to finish only after both active and rejected requests have arrived.
  try {
    await Promise.race([Promise.all([activeLimitReached, overflowReached]), responsesPending]);
    assert.equal(maxObservedWorkers, 2);
    assert.equal(rejected, 2);
  } finally {
    releaseBarrier();
  }
  const responses = await responsesPending;
  const statuses = responses.map(r => r.status).sort();
  assert.deepEqual(statuses, [200, 200, 200, 200, 429, 429]);
  for (const res of responses.filter(r => r.status === 429)) {
    assert.equal(res.headers.get('retry-after'), '5');
  }

  // Revoked associate key rejected.
  manageOfficeUser(dbPath, 'assoc-user', 'disable', { actorUserId: 'ca-user' });
  const revForm = new FormData();
  revForm.append('audio', new Blob([wav], { type: 'audio/wav' }), 'clip.wav');
  assert.equal((await fetch(`${officeBase}/api/v1/speech/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${assocToken}` },
    body: revForm,
  })).status, 401);

  // CA still works.
  assert.equal((await fetch(`${officeBase}/api/v1/speech/status`, {
    headers: { Authorization: `Bearer ${caToken}` },
  })).status, 200);
});
