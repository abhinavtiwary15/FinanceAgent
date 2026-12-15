const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const gateLockFile = path.resolve(__dirname, '../../agents/bin/gate-lock.cjs');
if (!fs.existsSync(gateLockFile)) {
  test('gate-lock suite requires omitted agents/bin/gate-lock.cjs', t => {
    t.skip('Skipped in public export: requires omitted agents/bin/gate-lock.cjs.');
  });
  return;
}
const { acquireGateLock } = require(gateLockFile);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finagent-gate-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'finagent-gate.lock');
  const messages = [];
  const options = { task: 'T-017', level: 'L2', pollMs: 10, waitMs: 500, log: text => messages.push(text) };
  function write(pid, startedAt = new Date().toISOString()) {
    fs.writeFileSync(file, JSON.stringify({ token: 'synthetic-holder', pid, task: 'T-111', level: 'L1', startedAt }));
  }
  return { file, options, messages, write };
}

test('a gate waits for a live holder and reports ownership before acquisition', async t => {
  const { file, options, messages } = fixture(t);
  const first = await acquireGateLock(file, options);
  const second = acquireGateLock(file, { ...options, task: 'T-018' });
  assert.ok(messages.some(text => text.includes('Waiting') && text.includes('task=T-017')));
  first();
  const release = await second;
  assert.equal(JSON.parse(fs.readFileSync(file)).task, 'T-018');
  release();
  assert.equal(fs.existsSync(file), false);
});

test('dead and 45-minute-old live holders are reclaimed', async t => {
  const { file, options, messages, write } = fixture(t);
  const child = spawn(process.execPath, ['-e', '']);
  const pid = child.pid;
  await once(child, 'exit');
  write(pid);
  (await acquireGateLock(file, options))();
  write(process.pid, new Date(Date.now() - 46 * 60_000).toISOString());
  (await acquireGateLock(file, options))();
  assert.equal(messages.filter(line => line.startsWith('Reclaiming')).length, 2);
  assert.equal(fs.existsSync(file), false);
});

test('timeout and cancellation preserve another holder; previous owner cannot release its successor', async t => {
  const { file, options, write } = fixture(t);
  write(process.pid);
  await assert.rejects(acquireGateLock(file, { ...options, waitMs: 20 }), /Timed out/);
  const signal = AbortSignal.timeout(20);
  await assert.rejects(acquireGateLock(file, { ...options, signal }), { name: 'AbortError' });
  assert.equal(JSON.parse(fs.readFileSync(file)).token, 'synthetic-holder');
  fs.rmSync(file);
  const release = await acquireGateLock(file, options);
  write(process.pid, new Date(Date.now() - 46 * 60_000).toISOString());
  const newer = await acquireGateLock(file, options);
  release();
  assert.equal(fs.existsSync(file), true);
  newer();
  assert.equal(fs.existsSync(file), false);
});
