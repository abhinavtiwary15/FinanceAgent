const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const source = path.resolve(__dirname, '../..');
const scrubPath = path.join(source, 'agents/bin/scrub.cjs');
if (!fs.existsSync(scrubPath)) {
  test('hygiene-adversarial suite requires omitted agents/bin/scrub.cjs', t => {
    t.skip('Skipped in public export: requires omitted agents/bin/scrub.cjs.');
  });
  return;
}
const scrub = require(scrubPath);

function makeRepo(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't018-adv-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const dir = path.join(temp, 'repo');
  fs.mkdirSync(dir);
  function run(bin, args, cwd = dir, expected = 0) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^GIT_(INDEX_FILE|DIR|WORK_TREE|PREFIX|COMMON_DIR)$/i.test(key)) delete env[key];
    const out = spawnSync(bin, args, { cwd, env, encoding: 'utf8' });
    const log = out.stdout + out.stderr;
    if (expected !== null) assert.equal(out.status, expected, log);
    return { status: out.status, log };
  }
  const git = (...args) => run('git', args);
  const cli = (...args) => run(process.execPath, ['agents/bin/coord.cjs', ...args]);
  git('init', '-b', 'dev/office-suite');
  git('config', 'user.name', 'Synthetic Tester');
  git('config', 'user.email', 'tester@example.invalid');
  for (const sub of ['hooks', 'bin']) fs.cpSync(path.join(source, 'agents', sub), path.join(dir, 'agents', sub), { recursive: true });
  fs.mkdirSync(path.join(dir, 'agents/tasks'));
  fs.mkdirSync(path.join(dir, 'agents/chat'));
  fs.mkdirSync(path.join(dir, 'agents/evidence'));
  fs.writeFileSync(path.join(dir, 'agents/scrub-allowlist.json'), JSON.stringify({ legacy: {} }, null, 2));
  const scripts = Object.fromEntries(['lint', 'typecheck', 'contract:check', 'agent:scrub-check', 'test'].map(n => [n, 'node -e "process.exit(0)" --']));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts }));
  git('add', '.');
  git('commit', '-m', 'bootstrap');
  return { dir, temp, git, cli, run };
}

test('adversarial chat normalization: mixed CRLF and EOF whitespace pass; internal spaces, BOM diff, and 1-char edit fail across worktrees', t => {
  const { dir, temp, git, cli, run } = makeRepo(t);
  const name = '20261211T000000001Z-codex-T-018-CLAIM.md';
  const lfBody = '---\nagent: codex\n---\nline one\nline two\n';
  fs.writeFileSync(path.join(dir, 'agents/chat', name), lfBody);
  git('add', '.');
  git('commit', '-m', 'T-018: add chat entry');

  const wt1 = path.join(temp, 'wt1');
  const wt2 = path.join(temp, 'wt2');
  git('worktree', 'add', '-b', 'branch-1', wt1);
  git('worktree', 'add', '-b', 'branch-2', wt2);

  // Mixed CRLF/LF + trailing blank lines at EOF in wt1 -> normalized equal
  fs.writeFileSync(path.join(wt1, 'agents/chat', name), '---\r\nagent: codex\n---\r\nline one\r\nline two\n\n  ');
  // Entry missing in wt2 -> still succeeds (only present entries compared)
  fs.rmSync(path.join(wt2, 'agents/chat', name));
  assert.equal(cli('chat', '1').status, 0);

  // Real 1-char edit in wt1 -> must fail
  fs.writeFileSync(path.join(wt1, 'agents/chat', name), '---\nagent: codex\n---\nline one\nline twX\n');
  const editErr = run(process.execPath, ['agents/bin/coord.cjs', 'chat', '1'], dir, 1);
  assert.match(editErr.log, /Conflicting immutable chat entries/);

  // Trailing space inside body in wt1 -> must fail
  fs.writeFileSync(path.join(wt1, 'agents/chat', name), '---\nagent: codex\n---\nline one \nline two\n');
  const spaceErr = run(process.execPath, ['agents/bin/coord.cjs', 'chat', '1'], dir, 1);
  assert.match(spaceErr.log, /Conflicting immutable chat entries/);

  // BOM prefix difference in wt2 (with wt1 restored) -> normalized equal in T-053
  fs.writeFileSync(path.join(wt1, 'agents/chat', name), lfBody);
  fs.writeFileSync(path.join(wt2, 'agents/chat', name), '\uFEFF' + lfBody);
  const bomOut = run(process.execPath, ['agents/bin/coord.cjs', 'chat', '1'], dir, 0);
  assert.equal(bomOut.status, 0);
});

test('adversarial scanner: detects paths, emails, tokens, machine name without printing matched values, and enforces exact legacy sha256', t => {
  const host = os.hostname();
  const sample = [
    'win=C:\\Users\\alice_synth\\Desktop\\secret.txt', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    'posix=/home/alice_synth/project/file.txt',
    'email=alice.synth@example.invalid',
    'url_user=https://alice.synth:pw@example.invalid/repo',
    'tok1=' + 'ghp_' + 'x'.repeat(24),
    'tok2=' + 'AI' + 'za' + 'y'.repeat(20),
    'tok3=' + 'AQ' + '.' + 'z'.repeat(16),
    'tok4=-----BEGIN ' + 'RSA PRIVATE KEY-----',
    'host=' + host,
  ].join('\n');

  const hits = scrub.inspect(sample, { username: 'alice_synth', hostname: host });
  const kinds = new Set(hits.map(h => h.kind));
  assert.ok(kinds.has('absolute-path'));
  assert.ok(kinds.has('email'));
  assert.ok(kinds.has('key-like'));
  assert.ok(kinds.has('machine-name'));

  // report() must never print matched values
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    scrub.report({ results: hits.map(h => ({ file: 'agents/chat/test.md', ...h, grandfathered: false })), blocked: hits.length, allowed: 0, rewritten: 0 });
  } finally {
    console.log = origLog;
  }
  const printed = logs.join('\n');
  for (const secretVal of ['alice_synth', 'example.invalid', 'ghp_', 'AI' + 'za', 'AQ.', host]) {
    assert.equal(printed.includes(secretVal), false, 'Leaked matched value: ' + secretVal);
  }

  // Exact fingerprint check: editing one legacy file by 1 char makes it blocked again
  const { dir, git, run } = makeRepo(t);
  const rel = 'agents/chat/20261211T000000002Z-codex-T-018-HANDOFF.md';
  const origContent = 'Path: C:\\Users\\alice_synth\\Desktop\\file.txt\n'; // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
  fs.writeFileSync(path.join(dir, rel), origContent);
  fs.writeFileSync(path.join(dir, 'agents/scrub-allowlist.json'), JSON.stringify({
    legacy: { [rel]: { sha256: scrub.fingerprint(origContent), kinds: ['absolute-path'] } },
  }, null, 2));
  assert.equal(scrub.scan(dir, { identity: { username: 'other', hostname: 'otherhost' } }).blocked, 0);

  fs.writeFileSync(path.join(dir, rel), origContent + 'x');
  assert.equal(scrub.scan(dir, { identity: { username: 'other', hostname: 'otherhost' } }).blocked, 1);

  // Staged chat entry with C:\Users path is blocked by pre-commit hook
  run(process.execPath, ['agents/bin/coord.cjs', 'setup'], dir);
  git('checkout', '-b', 'task/T-018-test');
  git('add', rel);
  const commitRes = run('git', ['commit', '-m', 'T-018: staged path'], dir, 1);
  assert.match(commitRes.log, /Evidence scan: 1 blocked/);
});
