const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runPowerShell } = require('../../scripts/run-ps.cjs');

test('ISS-001/002 missing pwsh on fake PATH explains installation and exits 1', t => { // portability-fixture: Synthetic launcher names and paths, not host executables.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-pwsh-')); // portability-fixture: Synthetic launcher names and paths, not host executables.
  t.after(() => fs.rmdirSync(dir));
  const cli = path.join(__dirname, '../../scripts/run-ps.cjs');
  const child = spawnSync(process.execPath, [cli, 'scripts/try-demo.ps1'], {
    env: { PATH: dir, SystemRoot: process.env.SystemRoot || '' }, encoding: 'utf8',
  });
  assert.equal(child.status, 1, child.error?.message);
  assert.match(child.stderr, /PowerShell 7 is required/);
  assert.match(child.stderr, /learn\.microsoft\.com\/.*#install-the-msi-package/);
  assert.match(child.stderr, /winget install --id Microsoft\.PowerShell --source winget --installer-type wix/);
  console.log('Missing fake PATH exit:', child.status);
  console.log(child.stderr.trim());
});

test('ISS-001/002 fake pwsh on PATH receives script arguments unchanged and reports exit', t => { // portability-fixture: Synthetic launcher names and paths, not host executables.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-pwsh-')); // portability-fixture: Synthetic launcher names and paths, not host executables.
  const exe = path.join(dir, process.platform === 'win32' ? 'pwsh.exe' : 'pwsh');
  fs.writeFileSync(exe, 'synthetic executable marker');
  t.after(() => { fs.unlinkSync(exe); fs.rmdirSync(dir); });
  const args = ['scripts/try-office.ps1', '-Port', '3456', 'with spaces'];
  const env = { PATH: dir };
  const invoke = t.mock.fn((_exe, args) => args.includes('-Command') ? { status: 0, stdout: '7\n' } : { status: 7 });
  assert.equal(runPowerShell(args, { env, spawn: invoke }), 7);
  assert.equal(invoke.mock.callCount(), 2);
  const [resolved, forwarded, options] = invoke.mock.calls[1].arguments;
  assert.equal(resolved, exe);
  assert.deepEqual(forwarded, ['-NoProfile', '-File', ...args]);
  assert.equal(options.shell, false);
  console.log('Fake pwsh received exact argument vector; exit 7 propagated.'); // portability-fixture: Synthetic launcher names and paths, not host executables.
});

test('ISS-001/002 Windows can use Program Files and Store execution aliases', t => {
  const env = { Path: 'C:\\synthetic-path', ProgramFiles: 'C:\\synthetic-programs', LocalAppData: 'C:\\synthetic-local' }; // portability-fixture: Synthetic launcher names and paths, not host executables.
  const programs = 'C:\\synthetic-programs\\PowerShell\\7\\pwsh.exe'; // portability-fixture: Synthetic launcher names and paths, not host executables.
  const store = 'C:\\synthetic-local\\Microsoft\\WindowsApps\\pwsh.exe'; // portability-fixture: Synthetic launcher names and paths, not host executables.
  for (const expected of [programs, store]) {
    const spawn = t.mock.fn((_exe, args) => ({ status: 0, stdout: args.includes('-Command') ? '7\n' : '' }));
    assert.equal(runPowerShell(['trial.ps1'], {
      env, platform: 'win32', exists: filename => filename === expected, spawn,
    }), 0);
    assert.equal(spawn.mock.calls[0].arguments[0], expected);
  }
});


test('ISS-001/002 a PowerShell 6 candidate cannot launch the trial', t => {
  const spawn = t.mock.fn(() => ({ status: 0, stdout: '6\n' }));
  const print = t.mock.fn();
  assert.equal(runPowerShell(['trial.ps1'], {
    env: { PATH: process.cwd() }, exists: () => true, spawn, print,
  }), 1);
  assert.ok(spawn.mock.calls.every(call => call.arguments[1].includes('-Command')));
  assert.match(print.mock.calls[0].arguments[0], /PowerShell 7 is required/);
});

