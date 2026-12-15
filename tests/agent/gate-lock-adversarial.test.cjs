const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once, on } = require('node:events');
const gateLockFile = path.resolve(__dirname, '../../agents/bin/gate-lock.cjs');
if (!fs.existsSync(gateLockFile)) {
  test('gate-lock-adversarial suite requires omitted agents/bin/gate-lock.cjs', t => {
    t.skip('Skipped in public export: requires omitted agents/bin/gate-lock.cjs.');
  });
  return;
}
const { acquireGateLock } = require(gateLockFile);
const gateLockPath = require.resolve(gateLockFile);

test('adversarial: simultaneous multi-process lock acquisitions serialize with zero overlap', { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-adv-sim-'));
  const file = path.join(dir, 'finagent-gate.lock');
  const eventsFile = path.join(dir, 'events.log');
  const childCode = `
    const fs = require('node:fs');
    const { once } = require('node:events');
    const { acquireGateLock } = require(${JSON.stringify(gateLockPath)});
    const go = once(process, 'message');
    process.send('ready');
    (async () => {
      await go;
      let waiting = false;
      const release = await acquireGateLock(${JSON.stringify(file)}, {
        task: 'T-017', level: 'L2', pollMs: 15, waitMs: 5000, log(message) {
          if (!waiting && message.startsWith('Waiting for gate lock')) {
            waiting = true;
            process.send('waiting');
          }
        },
      });
      try {
        fs.appendFileSync(${JSON.stringify(eventsFile)}, 'enter:' + process.pid + '\\n');
        const done = once(process, 'message');
        process.send('acquired');
        await done;
        fs.appendFileSync(${JSON.stringify(eventsFile)}, 'exit:' + process.pid + '\\n');
      } finally { release(); }
      process.disconnect();
    })().catch(error => {
      console.error(error);
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    });
  `;
  let releaseParent;
  const children = [];
  t.after(async () => {
    releaseParent?.();
    for (const { proc, closed } of children) if (!closed.done) proc.kill();
    await Promise.allSettled(children.map(child => child.closed.result));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  releaseParent = await acquireGateLock(file, { log: () => {} });

  function child() {
    const proc = spawn(process.execPath, ['-e', childCode], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const closed = { done: false, result: once(proc, 'close').then(([code]) => {
      closed.done = true;
      return code;
    }) };
    return { proc, closed, messages: on(proc, 'message', { close: ['exit'] }) };
  }
  async function expectMessage(worker, expected) {
    const result = await worker.messages.next();
    assert.equal(result.value?.[0], expected, 'child ' + worker.proc.pid + ' should report ' + expected);
    return worker;
  }
  children.push(child(), child(), child());
  await Promise.all(children.map(worker => expectMessage(worker, 'ready')));
  for (const { proc } of children) proc.send('start');
  await Promise.all(children.map(worker => expectMessage(worker, 'waiting')));
  assert.equal(fs.existsSync(eventsFile), false, 'all contenders waited while the parent owned the lock');
  releaseParent();
  releaseParent = null;

  const acquisitions = new Map(children.map(worker => [worker, expectMessage(worker, 'acquired')]));
  while (acquisitions.size) {
    const worker = await Promise.race(acquisitions.values());
    acquisitions.delete(worker);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, worker.proc.pid);
    worker.proc.send('release');
  }
  assert.deepEqual(await Promise.all(children.map(worker => worker.closed.result)), [0, 0, 0]);
  const lines = fs.readFileSync(eventsFile, 'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length, 6);
  for (let i = 0; i < lines.length; i += 2) {
    assert.ok(lines[i].startsWith('enter:') && lines[i + 1] === 'exit:' + lines[i].slice(6), lines.join(','));
  }
  assert.equal(fs.existsSync(file), false);
});

test('adversarial: a Windows sharing error reading a disappearing transition retries without stealing', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-adv-sharing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'finagent-gate.lock');
  const mutex = file + '.transition';
  const originalRead = fs.readFileSync;
  const messages = [];
  let observed = false;
  fs.writeFileSync(mutex, JSON.stringify({ pid: process.pid }));
  t.mock.method(fs, 'readFileSync', (filename, ...args) => {
    if (filename === mutex && !observed) {
      observed = true;
      throw Object.assign(new Error('Simulated sharing violation'), { code: 'EPERM', syscall: 'open' });
    }
    return originalRead(filename, ...args);
  });
  const release = await acquireGateLock(file, { pollMs: 10, waitMs: 500, log(message) {
    messages.push(message);
    if (message.startsWith('Waiting for gate lock')) {
      assert.ok(fs.existsSync(mutex), 'the contender never removed the live transition');
      fs.unlinkSync(mutex);
    }
  } });
  release();
  assert.ok(observed);
  assert.match(messages[0], /^Waiting for gate lock/);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('adversarial: stale lock with a live recycled PID (>45m old) is reclaimed', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-adv-stale-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'finagent-gate.lock');
  const staleStart = new Date(Date.now() - 46 * 60_000).toISOString();
  fs.writeFileSync(file, JSON.stringify({ token: 'recycled-pid-holder', pid: process.pid, task: 'T-999', level: 'L1', startedAt: staleStart }));
  const logs = [];
  const release = await acquireGateLock(file, { task: 'T-017', level: 'L2', pollMs: 10, waitMs: 500, log: m => logs.push(m) });
  try {
    assert.ok(logs.some(m => m.includes('Reclaiming gate lock')));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).task, 'T-017');
  } finally {
    release();
  }
});

test('adversarial: corrupt lock file waits while fresh and is reclaimed once stale', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-adv-corrupt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'finagent-gate.lock');
  fs.writeFileSync(file, '{not-valid-json');
  await assert.rejects(
    acquireGateLock(file, { task: 'T-017', level: 'L2', pollMs: 10, waitMs: 40, staleMs: 60_000, log: () => {} }),
    /Timed out/
  );
  const old = new Date(Date.now() - 5000);
  fs.utimesSync(file, old, old);
  const release = await acquireGateLock(file, { task: 'T-017', level: 'L2', pollMs: 10, waitMs: 200, staleMs: 1000, log: () => {} });
  release();
  assert.equal(fs.existsSync(file), false);
});

test('adversarial: lock on a missing or unwritable directory fails loudly', async t => {
  const missing = path.join(os.tmpdir(), 'nonexistent-gate-dir-' + Date.now(), 'finagent-gate.lock');
  await assert.rejects(
    acquireGateLock(missing, { task: 'T-017', level: 'L2', pollMs: 10, waitMs: 100, log: () => {} }),
    /ENOENT|EACCES|EPERM/
  );
});

test('adversarial: aborted wait preserves existing holder and cleans up pending transition file', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-adv-abort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'finagent-gate.lock');
  fs.writeFileSync(file, JSON.stringify({ token: 'live-holder', pid: process.pid, task: 'T-010', level: 'L1', startedAt: new Date().toISOString() }));
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  await assert.rejects(
    acquireGateLock(file, { task: 'T-017', level: 'L2', pollMs: 10, waitMs: 2000, signal: ac.signal, log: () => {} }),
    { name: 'AbortError' }
  );
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).token, 'live-holder');
  assert.equal(fs.existsSync(file + '.transition'), false);
});
