const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { findWindowsPowerShell } = require('../test-executables.cjs');
const { validateCsv } = require('../../scripts/check-data.cjs');

const source = path.resolve(__dirname, '../..');
const prune = path.join(source, 'agents/bin/prune.cjs');
const coord = path.join(source, 'agents/bin/coord.cjs');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX)$/i.test(key)));

function command(name, args, cwd) {
  return spawnSync(name, args, { cwd, env, encoding: 'utf8', windowsHide: true });
}

function repository(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't058-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  function gitAt(cwd, ...args) {
    const result = command('git', args, cwd);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const git = (...args) => gitAt(repo, ...args);
  git('init', '-b', 'dev/office-suite');
  git('config', 'user.name', 'Synthetic Tester');
  git('config', 'user.email', 'tester@example.invalid');
  git('config', 'core.hooksPath', path.join(tmp, 'unused-hooks'));
  fs.writeFileSync(path.join(repo, 'original.txt'), 'synthetic\n');
  git('add', 'original.txt');
  git('commit', '-m', 'bootstrap');
  function worktree(name, ref) {
    const folder = path.join(tmp, name);
    git('worktree', 'add', '-b', ref, folder);
    return folder;
  }
  return { repo, git, gitAt, worktree };
}

test('prune defaults to dry run and removes only clean integrated task worktrees with --apply', t => {
  if (!fs.existsSync(prune)) { t.skip('Skipped in public export: requires omitted agents/bin/prune.cjs.'); return; }
  const { repo, git, gitAt, worktree } = repository(t);
  const clean = worktree('clean', 'task/T-901-clean');
  const dirty = worktree('dirty', 'task/T-902-dirty');
  const unmerged = worktree('unmerged', 'task/T-903-unmerged');
  const locked = worktree('locked', 'task/T-904-locked');
  const nonTask = worktree('review', 'coordination/review');
  const primaryTask = 'task/T-905-primary';
  git('switch', '-c', primaryTask);
  fs.writeFileSync(path.join(dirty, 'draft.txt'), 'keep me');
  fs.writeFileSync(path.join(unmerged, 'new.txt'), 'unmerged');
  gitAt(unmerged, 'add', 'new.txt');
  gitAt(unmerged, 'commit', '-m', 'unmerged work');
  git('worktree', 'lock', locked);
  const dry = command(process.execPath, [prune], repo);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /git push backup --all/);
  assert.match(dry.stdout, /Eligible task\/T-901-clean/);
  assert.doesNotMatch(dry.stdout, /Eligible .*(?:dirty|unmerged|locked|coordination|primary)/);
  assert.ok(fs.existsSync(clean));
  const applied = command(process.execPath, [prune, '--apply'], repo);
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /Removed task\/T-901-clean/);
  assert.equal(fs.existsSync(clean), false);
  for (const dir of [dirty, unmerged, locked, nonTask, repo]) assert.ok(fs.existsSync(dir));
  assert.ok(git('rev-parse', 'refs/heads/task/T-901-clean'));
  assert.equal(fs.readFileSync(path.join(dirty, 'draft.txt'), 'utf8'), 'keep me');
});

test('prune refuses both modes from a dirty caller', t => {
  if (!fs.existsSync(prune)) { t.skip('Skipped in public export: requires omitted agents/bin/prune.cjs.'); return; }
  const { repo, worktree } = repository(t);
  const target = worktree('target', 'task/T-906-clean');
  fs.writeFileSync(path.join(repo, 'caller-draft.txt'), 'synthetic');
  for (const flags of [[], ['--apply']]) {
    const result = command(process.execPath, [prune, ...flags], repo);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /clean checkout/);
    assert.ok(fs.existsSync(target));
  }
});

test('board defaults to active cards and --all includes merged cards', t => {
  if (!fs.existsSync(coord)) { t.skip('Skipped in public export: requires omitted agents/bin/coord.cjs.'); return; }
  const { repo } = repository(t);
  const cards = path.join(repo, 'agents/tasks');
  fs.mkdirSync(cards, { recursive: true });
  for (const [id, status] of [['T-901','OPEN'], ['T-902','MERGED'], ['T-903','BLOCKED']]) {
    fs.writeFileSync(path.join(cards, id + '.md'), [
      '---', 'id: "' + id + '"', 'title: "Synthetic card"', 'owner: "codex"', 'reviewer: "gemini"',
      'level: "L1"', 'depends_on: []', 'status: "' + status + '"', 'branch: "task/' + id + '-fixture"', '---',
    ].join('\n') + '\n');
  }
  const active = command(process.execPath, [coord, 'board'], repo);
  assert.equal(active.status, 0, active.stderr);
  assert.match(active.stdout, /T-901 OPEN/);
  assert.match(active.stdout, /T-903 BLOCKED/);
  assert.doesNotMatch(active.stdout, /T-902/);
  const all = command(process.execPath, [coord, 'board', '--all'], repo);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /T-902 MERGED/);
});

test('dataset checker rejects a synthetic CSV copy with a row removed', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't058-data-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const name = 'gstr2b_500.csv';
  const copy = path.join(tmp, name);
  const input = fs.readFileSync(path.join(source, 'data', name), 'utf8').trimEnd();
  fs.writeFileSync(copy, input + '\n');
  assert.match(validateCsv(copy), /453 rows/);
  fs.writeFileSync(copy, input.slice(0, input.lastIndexOf('\n')) + '\n');
  assert.throws(() => validateCsv(copy), /expected 453 rows, observed 452/i);
});

test('adversarial: prune rejects unknown flags and preserves all worktrees and branches', t => {
  if (!fs.existsSync(prune)) { t.skip('Skipped in public export: requires omitted agents/bin/prune.cjs.'); return; }
  const { repo, git, worktree } = repository(t);
  const clean = worktree('clean', 'task/T-910-clean');
  for (const badFlag of ['--force', '--delete-branches', 'task/T-910-clean']) {
    const res = command(process.execPath, [prune, badFlag], repo);
    assert.equal(res.status, 1);
    assert.ok(fs.existsSync(clean));
    assert.ok(git('rev-parse', 'refs/heads/task/T-910-clean'));
  }
});

test('adversarial: prune skips worktrees with untracked files and detached worktrees', t => {
  if (!fs.existsSync(prune)) { t.skip('Skipped in public export: requires omitted agents/bin/prune.cjs.'); return; }
  const { repo, git, worktree } = repository(t);
  const untracked = worktree('untracked', 'task/T-911-untracked');
  fs.writeFileSync(path.join(untracked, 'scratch.tmp'), 'untracked\n');
  const detached = path.join(path.dirname(repo), 'detached');
  git('worktree', 'add', '--detach', detached);
  const applied = command(process.execPath, [prune, '--apply'], repo);
  assert.equal(applied.status, 0, applied.stderr);
  assert.doesNotMatch(applied.stdout, /Removed/);
  assert.ok(fs.existsSync(untracked));
  assert.ok(fs.existsSync(detached));
  assert.ok(fs.existsSync(repo));
});

test('adversarial: prune never removes main branch worktree even if named task/*', t => {
  if (!fs.existsSync(prune)) { t.skip('Skipped in public export: requires omitted agents/bin/prune.cjs.'); return; }
  const { repo, git, worktree } = repository(t);
  const mainWt = worktree('main-wt', 'main');
  const applied = command(process.execPath, [prune, '--apply'], repo);
  assert.equal(applied.status, 0, applied.stderr);
  assert.doesNotMatch(applied.stdout, /Removed.*main/);
  assert.ok(fs.existsSync(mainWt));
  assert.ok(git('rev-parse', 'refs/heads/main'));
});

test('adversarial: board rejects invalid flags and still reports INVALID cards in default mode', t => {
  if (!fs.existsSync(coord)) { t.skip('Skipped in public export: requires omitted agents/bin/coord.cjs.'); return; }
  const { repo } = repository(t);
  const cards = path.join(repo, 'agents/tasks');
  fs.mkdirSync(cards, { recursive: true });
  fs.writeFileSync(path.join(cards, 'T-920.md'), '---\nid: "T-920"\nstatus: "BOGUS"\n---\n');
  const badFlag = command(process.execPath, [coord, 'board', '--bogus'], repo);
  assert.equal(badFlag.status, 1);
  const active = command(process.execPath, [coord, 'board'], repo);
  assert.equal(active.status, 1);
  assert.match(active.stdout, /T-920\s+INVALID/);
});

test('adversarial: validateCsv rejects corrupted header and ragged row columns', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't058-csv-adv-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const badHeader = path.join(tmp, 'purchase_register_500.csv');
  fs.writeFileSync(badHeader, 'wrong,header\n1,2\n');
  assert.throws(() => validateCsv(badHeader), /Header mismatch/);

  const ragged = path.join(tmp, 'gstr2b_500.csv');
  const lines = fs.readFileSync(path.join(source, 'data', 'gstr2b_500.csv'), 'utf8').trimEnd().split(/\r?\n/);
  lines[1] = 'only_one_column';
  fs.writeFileSync(ragged, lines.join('\n') + '\n');
  assert.throws(() => validateCsv(ragged), /CSV_RECORD_INCONSISTENT_FIELDS_LENGTH/i);
});

test('adversarial: collect-diagnostics.ps1 omits user profile path and secret patterns', t => {
  const powerShell = findWindowsPowerShell();
  if (!powerShell) {
    t.skip('Windows PowerShell 5.1 is unavailable for the diagnostics script.');
    return;
  }
  const res = command(powerShell, ['-NoProfile', '-NonInteractive', '-File', path.join(source, 'scripts/collect-diagnostics.ps1')], source);
  assert.equal(res.status, 0, res.stderr);
  const savedMatch = res.stdout.match(/Saved in OS temp:\s*(\S+)/);
  assert.ok(savedMatch, 'Expected saved temp filename in diag output');
  const savedPath = path.join(os.tmpdir(), savedMatch[1]);
  try {
    const body = res.stdout + '\n' + fs.readFileSync(savedPath, 'utf8');
    const userProfile = process.env.USERPROFILE || '';
    if (userProfile) assert.equal(body.includes(userProfile), false, 'Diag leaked USERPROFILE');
    assert.doesNotMatch(body, /AIza[A-Za-z0-9_-]{16,}|AQ\.[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z0-9 ]+-----/);
  } finally {
    fs.rmSync(savedPath, { force: true });
  }
});
