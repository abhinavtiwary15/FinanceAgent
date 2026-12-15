const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const test = require('node:test');

test('desktop sample host uses a private loopback origin and stops on disconnect', { timeout: 30000 }, async () => {
  const child = fork('scripts/agent-demo.cjs', [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = once(child, 'exit');
  let address;
  try {
    const [{ samplePort }] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(20000) }),
      exited.then(([code]) => { throw new Error('Sample host exited during startup: ' + code); }),
    ]);
    assert.ok(Number.isInteger(samplePort) && samplePort > 0);
    address = 'http://127.0.0.1:' + samplePort;
    const health = await fetch(address + '/api/v1/health');
    assert.equal(health.status, 200);
    const foreign = await fetch(address + '/api/v1/health', {
      headers: { Origin: 'https://unrelated.example' },
    });
    assert.equal(foreign.status, 403);
  } finally {
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill(), 5000);
    try {
      const [code] = await exited;
      assert.equal(code, 0);
    } finally {
      clearTimeout(timer);
    }
  }
  await assert.rejects(fetch(address + '/api/v1/health'));
});
