const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

const rows = [];
const testEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(CASE_GMAIL_|AUTH_MODE$|ACCESS_USERS_JSON$|DEMO_MODE$|VERCEL$|GEMINI_API_KEY$|BIGQUERY_|CORS_ORIGIN$|REVIEW_REDIS_REST_|DECISIONFORGE_(?!PYTHON$)|FINAGENT_)/i.test(name)));

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, env: testEnv, stdio: 'inherit', windowsHide: true });
}

function runNpm(args, cwd) {
  if (process.platform === 'win32') {
    // Arguments are fixed below. npm.cmd needs cmd.exe on Windows.
    return run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm.cmd', ...args], cwd);
  }
  return run('npm', args, cwd);
}

function result(label, output) {
  const passed = !output.error && output.status === 0;
  rows.push([label, passed ? 'PASS' : 'FAIL',
    passed ? '' : output.error?.message || output.signal || 'exit ' + output.status]);
  return passed;
}

function main() {
  const checks = [
    ['npm ci', ['ci']],
    ['build', ['run', 'build']],
    ['contract:check', ['run', 'contract:check']],
    ['check:links', ['run', 'check:links']],
    ['check:data --public-export', ['run', 'check:data', '--', '--public-export']],
    ['npm test', ['test']],
    ['test:pilot', ['run', 'test:pilot']],
    ['test:browser', ['run', 'test:browser']],
  ];
  let candidate;
  try {
    if (!existsSync(path.join(__dirname, 'make-public-export.cjs'))) {
      throw new Error('Run this command from the private integration checkout.');
    }
    candidate = require('./make-public-export.cjs').createExport('HEAD');
    rows.push(['Create public export', 'PASS', '']);
  } catch (error) {
    rows.push(['Create public export', 'FAIL', error.message]);
  }
  const installed = candidate && result(checks[0][0], runNpm(checks[0][1], candidate.directory));
  if (!candidate) rows.push(['npm ci', 'SKIP', 'Export creation failed']);
  for (const [label, args] of checks.slice(1)) {
    if (installed) result(label, runNpm(args, candidate.directory));
    else rows.push([label, 'SKIP', 'Clean dependency installation failed or was skipped']);
  }
  if (candidate) {
    const docker = spawnSync('docker', ['info', '--format', '{{.OSType}}'],
      { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (docker.status === 0 && docker.stdout.trim() === 'linux') {
      result('Docker image build', run('docker', ['build', '.'], candidate.directory));
    } else {
      rows.push(['Docker image build', 'SKIP', 'Docker Linux daemon unavailable']);
    }
  } else {
    rows.push(['Docker image build', 'SKIP', 'Export creation failed']);
  }

  console.log('\n| Check | Result | Detail |\n| --- | --- | --- |');
  for (const row of rows) console.log('| ' + row.map(value => value.replaceAll('|', '/').replace(/[\r\n]+/g, ' ')).join(' | ') + ' |');
  if (rows.some(([, status]) => status === 'FAIL')) process.exitCode = 1;
}

main();
