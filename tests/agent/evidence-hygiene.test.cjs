const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const source = path.resolve(__dirname, '../..');
const scrubPath = path.join(source, 'agents/bin/scrub.cjs');
if (!fs.existsSync(scrubPath)) {
  test('evidence-hygiene suite requires omitted agents/bin/scrub.cjs', t => {
    t.skip('Skipped in public export: requires omitted agents/bin/scrub.cjs.');
  });
  return;
}
const { fingerprint, inspect, scan, scrubPaths } = require(scrubPath);
const identity = { username: 'synthetic-operator', hostname: 'synthetic-machine' };

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-hygiene-'));
  t.after(() => {
    const resolved = fs.realpathSync(temp);
    if (path.dirname(resolved) === fs.realpathSync(os.tmpdir()) && path.basename(resolved).startsWith('coord-hygiene-')) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 4 });
    }
  });
  const root = path.join(temp, 'repo');
  fs.mkdirSync(root);
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^GIT_(INDEX_FILE|DIR|WORK_TREE|PREFIX|COMMON_DIR)$/i.test(name)) delete env[name];
  function run(bin, args, status = 0) {
    const out = spawnSync(bin, args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(out.status, status, out.stderr);
    return out.stdout + out.stderr;
  }
  const git = (...args) => run('git', args);
  git('init', '--initial-branch=fixture');
  git('config', 'user.name', 'Synthetic Reviewer');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.hooksPath', 'disabled-fixture-hooks');
  git('config', 'core.autocrlf', 'false');
  fs.cpSync(path.join(source, 'agents/bin'), path.join(root, 'agents/bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'agents/chat'));
  fs.mkdirSync(path.join(root, 'agents/evidence'));
  fs.writeFileSync(path.join(root, 'agents/chat/README.md'), 'fixture\n');
  git('add', '.');
  git('commit', '-m', 'fixture');
  return { root, temp, git, run };
}

test('chat deduplicates CRLF and EOF whitespace, tolerates a missing copy, and rejects changed content', t => {
  const { root, temp, git, run } = fixture(t);
  const other = path.join(temp, 'other');
  git('worktree', 'add', '-b', 'other', other);
  const entry = '20261211T030000000Z-codex-T-018-CLAIM.md';
  const text = 'Synthetic message\nSecond line\n';
  function put(dir, value) { fs.writeFileSync(path.join(dir, 'agents/chat', entry), value); }
  const chat = expected => run(process.execPath, ['agents/bin/coord.cjs', 'chat', '20'], expected);
  put(root, text);
  assert.match(chat(0), /Synthetic message/);
  put(other, 'Synthetic message\r\nSecond line\r\n \t\r\n');
  assert.equal(chat(0).match(/Synthetic message/g).length, 1);
  put(other, 'Synthetic message\r\nChanged content\r\n');
  assert.match(chat(1), /Conflicting immutable chat entries: 20261211/);
});

test('scanner reports path, username, host, email and key categories without printing matched text', t => {
  const { root, run } = fixture(t);
  const evidence = path.join(root, 'agents/evidence/fixture.txt');
  const base = ['C:/Users/sample/Desktop/my_projects/DecisionForge/log.txt', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    'C:\\Users\\sample\\.codex\\worktrees\\task-fixture\\DecisionForge\\stderr.txt', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    'C:\\Users\\sample\\notes.txt', 'Person@sample.invalid', 'username=sample-user', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    'hostname=sample-machine', 'gh' + 'p_' + 'f'.repeat(30)].join('\n');
  fs.writeFileSync(evidence, base);
  const hits = inspect(base, identity);
  assert.deepEqual(hits.map(hit => hit.kind), [
    'absolute-path', 'absolute-path', 'absolute-path', 'email', 'username', 'machine-name', 'key-like',
  ]);
  assert.deepEqual(inspect('synthetic-operator synthetic-machine', identity).map(hit => hit.kind), ['username', 'machine-name']);
  const report = run(process.execPath, ['agents/bin/scrub.cjs'], 1);
  assert.match(report, /agents\/evidence\/fixture.txt:1 absolute-path/);
  assert.match(report, /7 blocked/);
  assert.doesNotMatch(report, /sample|ghp_/);
  assert.match(scrubPaths(base), /^<repo>\/log.txt\n<worktree>\\stderr.txt\n<home>\\notes.txt/);
  assert.equal(scan(root, { identity, write: true }).blocked, 4);
  assert.ok(fs.readFileSync(evidence, 'utf8').startsWith('<repo>'));
});

test('exact legacy fingerprint permits CRLF but not edited or newly staged evidence', t => {
  const { root, git } = fixture(t);
  const relative = 'agents/evidence/fixture.txt';
  const dest = path.join(root, relative);
  const prior = 'At C:/Users/sample/note.txt\n'; // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
  fs.writeFileSync(dest, prior.replaceAll('\n', '\r\n'));
  fs.writeFileSync(path.join(root, 'agents/scrub-allowlist.json'), JSON.stringify({
    legacy: { [relative]: { sha256: fingerprint(prior), kinds: ['absolute-path'] } },
  }));
  git('add', 'agents/scrub-allowlist.json');
  assert.equal(scan(root, { identity }).allowed, 1);
  fs.writeFileSync(dest, prior + 'Another line\n');
  git('add', relative);
  fs.writeFileSync(dest, 'sanitized checkout\n');
  assert.equal(scan(root, { identity }).blocked, 0);
  assert.equal(scan(root, { identity, staged: true }).blocked, 1);
});
