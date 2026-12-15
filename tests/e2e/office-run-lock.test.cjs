const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { officeIsReserved, reserveOffice } = require('../../desktop/office-run-lock.cjs');

test('OS lock rejects concurrent office work and disappears after abrupt process exit',
  { skip: !['win32', 'linux'].includes(process.platform), timeout: 12000 }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'finagent-office-process-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const child = spawn(process.execPath, ['-e', `
      require('./desktop/office-run-lock.cjs').reserveOffice(process.argv[1])
        .then(() => console.log('reserved'))
        .catch(error => { console.error(error.message); process.exitCode = 1; });
    `, root], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    const ended = once(child, 'exit');
    try {
      const [output] = await Promise.race([
        once(child.stdout, 'data', { signal: AbortSignal.timeout(6000) }),
        ended.then(([code]) => { throw new Error('Office lock holder exited during startup: ' + code); }),
      ]);
      assert.match(String(output), /reserved/);
      assert.equal(await officeIsReserved(root), true);
      await assert.rejects(reserveOffice(root), /Stop the host before backing up/);
    } finally {
      child.kill();
      await ended;
    }
    assert.equal(await officeIsReserved(root), false);
    const release = await reserveOffice(root);
    release();
  });
