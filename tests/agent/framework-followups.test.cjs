const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const source = path.resolve(__dirname, '../..');
const scrubPath = path.join(source, 'agents/bin/scrub.cjs');
if (!fs.existsSync(scrubPath)) {
  test('framework-followups suite requires omitted agents/ framework files', t => {
    t.skip('Skipped in public export: requires omitted agents/ framework files.');
  });
  return;
}
const scrub = require(scrubPath);

function makeRepo(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't053-framework-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const dir = path.join(temp, 'repo');
  fs.mkdirSync(dir);
  function run(bin, args, cwd = dir, expected = 0) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^GIT_(INDEX_FILE|DIR|WORK_TREE|PREFIX|COMMON_DIR)$/i.test(key)) delete env[key];
    }
    const out = spawnSync(bin, args, { cwd, env, encoding: 'utf8' });
    const log = out.stdout + out.stderr;
    if (expected !== null) assert.equal(out.status, expected, log);
    return { status: out.status, log };
  }
  const git = (...args) => run('git', args);
  const cli = (...args) => run(process.execPath, ['agents/bin/coord.cjs', ...args], dir, null);
  git('init', '-b', 'dev/office-suite');
  git('config', 'user.name', 'Synthetic Tester');
  git('config', 'user.email', 'tester@example.invalid');
  git('config', 'core.autocrlf', 'false');
  for (const sub of ['hooks', 'bin']) {
    fs.cpSync(path.join(source, 'agents', sub), path.join(dir, 'agents', sub), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, 'agents/tasks'));
  fs.mkdirSync(path.join(dir, 'agents/chat'));
  fs.mkdirSync(path.join(dir, 'agents/evidence'));
  fs.writeFileSync(path.join(dir, 'agents/chat/README.md'), 'test\n');
  fs.writeFileSync(path.join(dir, 'agents/scrub-allowlist.json'), JSON.stringify({ legacy: {} }, null, 2));
  const scripts = Object.fromEntries(
    ['lint', 'typecheck', 'contract:check', 'test'].map(n => [n, 'node -e "process.exit(0)" --']),
  );
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts }));
  git('add', '.');
  git('commit', '-m', 'bootstrap');
  return { dir, temp, git, cli, run };
}

function writeCard(dir, id, overrides = {}) {
  const card = {
    id,
    title: 'Synthetic task ' + id,
    owner: 'gemini',
    reviewer: 'codex',
    level: 'L0',
    depends_on: [],
    status: 'OPEN',
    branch: 'task/' + id + '-fixture',
    ...overrides,
  };
  const metadata = Object.entries(card).map(([k, v]) => k + ': ' + JSON.stringify(v));
  fs.writeFileSync(path.join(dir, 'agents/tasks', id + '.md'), ['---', ...metadata, '---', '', '# ' + id, ''].join('\n'));
}

test('a: agent:claim finds and claims a card present only on a matching task/T-###-* branch, and gives clear error when absent everywhere', t => {
  const { dir, temp, git, cli } = makeRepo(t);

  // Missing everywhere -> clear error mentioning task id and integration/task branch
  const missing = cli('claim', 'T-998', 'gemini');
  assert.equal(missing.status, 1);
  assert.match(missing.log, /T-998/);
  assert.match(missing.log, /not found/i);

  // Card only on task/T-999-fixture branch, absent from dev/office-suite
  git('checkout', '-b', 'task/T-999-fixture');
  writeCard(dir, 'T-999');
  git('add', 'agents/tasks/T-999.md');
  git('commit', '-m', 'T-999: add card on task branch');
  git('checkout', 'dev/office-suite');
  assert.equal(fs.existsSync(path.join(dir, 'agents/tasks/T-999.md')), false);

  const claimed = cli('claim', 'T-999', 'gemini');
  assert.equal(claimed.status, 0, claimed.log);
  const wtDir = path.join(temp, 'wt-T-999');
  assert.ok(fs.existsSync(wtDir), 'Expected worktree at ' + wtDir);
  const updated = fs.readFileSync(path.join(wtDir, 'agents/tasks/T-999.md'), 'utf8');
  assert.match(updated, /^status: "CLAIMED"/m);
});

test('a (adversarial): agent:claim rejects ambiguous multiple matching task/T-###-* branches and wrong owner on task branch', t => {
  const { dir, git, cli } = makeRepo(t);
  git('checkout', '-b', 'task/T-997-one');
  writeCard(dir, 'T-997', { branch: 'task/T-997-one', owner: 'codex', reviewer: 'gemini' });
  git('add', 'agents/tasks/T-997.md');
  git('commit', '-m', 'T-997: branch one');
  git('checkout', 'dev/office-suite');

  // Wrong owner on task branch
  const wrongOwner = cli('claim', 'T-997', 'gemini');
  assert.equal(wrongOwner.status, 1);
  assert.match(wrongOwner.log, /wrong owner|unavailable/i);

  // Multiple matching task branches
  git('checkout', '-b', 'task/T-997-two');
  git('checkout', 'dev/office-suite');
  const multi = cli('claim', 'T-997', 'codex');
  assert.equal(multi.status, 1);
  assert.match(multi.log, /Multiple task branches/i);
});

test('b: card parser tolerates blank lines in front matter (exact T-019 pattern), reports file and line on malformed cards, and board lists all cards', t => {
  const { dir, cli } = makeRepo(t);
  writeCard(dir, 'T-001');
  writeCard(dir, 'T-003');

  // Exact T-019 blank-line pattern inside front matter
  const t019 = [
    '---',
    'id: "T-019"',
    'title: "Local planner"',
    'owner: "codex"',
    'reviewer: "gemini"',
    'level: "L2"',
    'depends_on: []',
    'status: "OPEN"',
    'branch: "task/T-019-local-planner"',
    '',
    'summary: "Planner with blank line above."',
    '---',
    '',
    '# T-019',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'agents/tasks/T-019.md'), t019);

  const okBoard = cli('board');
  assert.equal(okBoard.status, 0, okBoard.log);
  assert.match(okBoard.log, /T-001\s+OPEN/);
  assert.match(okBoard.log, /T-019\s+OPEN/);
  assert.match(okBoard.log, /T-003\s+OPEN/);

  // Malformed card on line 4 -> board still lists T-001, T-002 (INVALID), T-003, T-019, and exits 1
  const badCard = [
    '---',
    'id: "T-002"',
    'title: "Bad card"',
    'owner: not-valid-json',
    'reviewer: "codex"',
    'level: "L0"',
    'depends_on: []',
    'status: "OPEN"',
    'branch: "task/T-002-bad"',
    '---',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'agents/tasks/T-002.md'), badCard);

  const badBoard = cli('board');
  assert.equal(badBoard.status, 1);
  assert.match(badBoard.log, /T-001\s+OPEN/);
  assert.match(badBoard.log, /T-002\s+INVALID/);
  assert.match(badBoard.log, /T-003\s+OPEN/);
  assert.match(badBoard.log, /T-019\s+OPEN/);
  assert.match(badBoard.log, /T-002\.md:4/);
});

test('b (adversarial): card parser reports file and 1-based line for missing colon-space and missing front matter', t => {
  const { dir, cli } = makeRepo(t);
  fs.writeFileSync(
    path.join(dir, 'agents/tasks/T-004.md'),
    ['---', 'id: "T-004"', 'badlinewithoutcolon', '---'].join('\n'),
  );
  const res1 = cli('board');
  assert.equal(res1.status, 1);
  assert.match(res1.log, /T-004\.md:3/);

  fs.writeFileSync(path.join(dir, 'agents/tasks/T-005.md'), '# No front matter\n');
  const res2 = cli('board');
  assert.equal(res2.status, 1);
  assert.match(res2.log, /T-005\.md:1/);

  // Leading BOM with valid card parses cleanly
  const validBom = [
    '\uFEFF---',
    'id: "T-006"',
    'title: "BOM card"',
    'owner: "gemini"',
    'reviewer: "codex"',
    'level: "L0"',
    'depends_on: []',
    'status: "OPEN"',
    'branch: "task/T-006-bom"',
    '---',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'agents/tasks/T-006.md'), validBom);
  assert.equal(cli('board').status, 1); // T-004/T-005 still invalid
  assert.match(cli('board').log, /T-006\s+OPEN/);

  // Leading BOM with malformed JSON on line 4 -> reports line 4 (not line 1)
  fs.writeFileSync(
    path.join(dir, 'agents/tasks/T-007.md'),
    ['\uFEFF---', 'id: "T-007"', 'title: "BOM bad"', 'owner: bad', 'reviewer: "codex"', 'level: "L0"', 'depends_on: []', 'status: "OPEN"', 'branch: "task/T-007-bad"', '---'].join('\n'),
  );
  assert.match(cli('board').log, /T-007\.md:4/);

  // Numeric status on line 8 -> reports line 8 instead of crashing on padEnd
  fs.writeFileSync(
    path.join(dir, 'agents/tasks/T-008.md'),
    ['---', 'id: "T-008"', 'title: "Num status"', 'owner: "gemini"', 'reviewer: "codex"', 'level: "L0"', 'depends_on: []', 'status: 123', 'branch: "task/T-008-num"', '---'].join('\n'),
  );
  assert.match(cli('board').log, /T-008\s+INVALID[\s\S]*T-008\.md:8/);

  // Wrong branch on line 9 -> reports line 9 instead of line 1
  fs.writeFileSync(
    path.join(dir, 'agents/tasks/T-009.md'),
    ['---', 'id: "T-009"', 'title: "Wrong branch"', 'owner: "gemini"', 'reviewer: "codex"', 'level: "L0"', 'depends_on: []', 'status: "OPEN"', 'branch: "task/T-000-wrong"', '---'].join('\n'),
  );
  assert.match(cli('board').log, /T-009\s+INVALID[\s\S]*T-009\.md:9/);
});

test('c: scrub scanner detects UNC paths and forward-slash Windows drive paths without breaking legacy allowlist', t => {
  const { root, dir, git } = (() => {
    const repo = makeRepo(t);
    return { root: repo.dir, dir: repo.dir, git: repo.git };
  })();

  const uncSample = [
    'Backup target: \\\\synth-filesrv\\finance_share\\gst\\2026\\pack.json',
    'IP UNC: \\\\192.168.10.20\\audit\\notes.txt',
    'Forward drive: D:/synthetic/exports/report.csv', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    'Extended UNC: \\\\?\\UNC\\synth-filesrv\\share\\doc.txt',
    'Other SMB: //synth-filesrv/share/other_user/doc.txt',
    'Colon UNC: path:\\\\synth-filesrv\\share\\doc.txt', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    'Colon drive: path:D:\\synthetic\\doc.txt', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    'Colon temp: path:/tmp/synthetic/doc.txt',
    'Safe URL: https://example.invalid/finance/report.csv',
    'Safe pipe: \\\\.\\pipe\\finagent-office-0000',
    'Safe comment: // comment/with/slash',
    'Safe placeholder: <home>\\\\AppData\\\\Local\\\\Temp\\\\x',
  ].join('\n');

  const hits = scrub.inspect(uncSample, { username: 'synth', hostname: 'synth-host' });
  assert.deepEqual(
    hits.map(h => h.line + ':' + h.kind),
    [
      '1:absolute-path',
      '2:absolute-path',
      '3:absolute-path',
      '4:absolute-path',
      '5:absolute-path',
      '6:absolute-path',
      '7:absolute-path',
      '8:absolute-path',
    ],
  );

  // Scrubber redacts UNC and drive paths without touching URLs
  const scrubbed = scrub.scrubPaths(uncSample);
  assert.doesNotMatch(scrubbed, /synth-filesrv/);
  assert.doesNotMatch(scrubbed, /D:\/synthetic/);
  assert.match(scrubbed, /https:\/\/example\.invalid\/finance\/report\.csv/);

  // Legacy allowlist still exempts exact fingerprint
  const rel = 'agents/evidence/unc-legacy.txt';
  const legacyBody = 'Legacy path: \\\\synth-filesrv\\share\\old.txt\n';
  fs.writeFileSync(path.join(dir, rel), legacyBody);
  fs.writeFileSync(
    path.join(dir, 'agents/scrub-allowlist.json'),
    JSON.stringify({ legacy: { [rel]: { sha256: scrub.fingerprint(legacyBody), kinds: ['absolute-path'] } } }),
  );
  git('add', 'agents/scrub-allowlist.json');
  const res = scrub.scan(root, { identity: { username: 'synth', hostname: 'synth-host' } });
  assert.equal(res.blocked, 0);
  assert.equal(res.allowed, 1);
});

test('d & e: normalizeChat strips leading UTF-8 BOM, rejects real edits, and agent:chat deduplicates across CRLF/LF branches', t => {
  const { dir, temp, git, cli } = makeRepo(t);
  const name = '20261212T000000001Z-gemini-T-053-CLAIM.md';
  const lf = '---\nagent: gemini\n---\nline one\nline two\n';
  fs.writeFileSync(path.join(dir, 'agents/chat', name), lf);
  git('add', '.');
  git('commit', '-m', 'T-053: add chat fixture');

  const wt1 = path.join(temp, 'wt-crlf');
  const wt2 = path.join(temp, 'wt-bom');
  git('worktree', 'add', '-b', 'branch-crlf', wt1);
  git('worktree', 'add', '-b', 'branch-bom', wt2);

  // Different line endings on branch-crlf + leading UTF-8 BOM on branch-bom
  fs.writeFileSync(path.join(wt1, 'agents/chat', name), lf.replaceAll('\n', '\r\n'));
  fs.writeFileSync(path.join(wt2, 'agents/chat', name), '\uFEFF' + lf);

  const ok = cli('chat', '10');
  assert.equal(ok.status, 0, ok.log);
  assert.equal(ok.log.match(new RegExp(name, 'g')).length, 1, 'Chat entry must not be printed twice');

  // Real 1-char edit with BOM still fails
  fs.writeFileSync(path.join(wt2, 'agents/chat', name), '\uFEFF' + lf.replace('line two', 'line twX'));
  const conflict = cli('chat', '10');
  assert.equal(conflict.status, 1);
  assert.match(conflict.log, /Conflicting immutable chat entries/);
});

test('card diagnostics reject invalid lifecycle, dependencies and duplicate fields', t => {
  const { dir, cli } = makeRepo(t);
  writeCard(dir, 'T-021', { status: 'NOT_A_TASK_STATE' });
  writeCard(dir, 'T-022', { depends_on: [42] });
  writeCard(dir, 'T-023');
  const cardFile = path.join(dir, 'agents/tasks/T-023.md');
  fs.writeFileSync(cardFile, fs.readFileSync(cardFile, 'utf8').replace('status: "OPEN"', 'status: 42\nstatus: "OPEN"'));
  const result = cli('board');
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /T-021\s+INVALID[^\n]*T-021\.md:8:/);
  assert.match(result.log, /T-022\s+INVALID[^\n]*T-022\.md:7:/);
  assert.match(result.log, /T-023\s+INVALID[^\n]*T-023\.md:9:.*duplicate/i);
});

test('device-namespace file paths are scrubbed while pipes and URLs remain intact', () => {
  const slash = String.fromCharCode(92);
  const device = (marker, parts) => slash.repeat(2) + [marker, ...parts].join(slash);
  const samples = [
    device('.', ['D:', 'synthetic', 'invoice.csv']),
    device('.', ['UNC', 'fixture-share', 'share', 'invoice.csv']),
    ['', '', '?', 'UNC', 'fixture-share', 'share', 'invoice.csv'].join('/'),
  ];
  const controls = [device('.', ['pipe', 'synthetic']), 'https://example.invalid/share/report.csv', '// comment/with/slash'];
  const content = [...samples, ...controls].join('\n');
  assert.deepEqual(scrub.inspect(content, {}), samples.map((_, i) => ({ line: i + 1, kind: 'absolute-path' })));
  assert.equal(scrub.scrubPaths(content), [...samples.map(() => '<home>'), ...controls].join('\n'));
});

test('adversarial: slash-normalized device drive and mixed-separator device UNC paths are flagged', () => {
  const samples = [
    '//./C:/synthetic/report.csv', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    '//?/D:/synthetic/notes.txt', // portability-fixture: Literal sample for the path scrubber, with no filesystem access.
    '//./UNC/synth-srv/share/doc.txt',
    '\\\\.\\pipe\\docker_engine',
    'https://example.invalid/a/b',
    '// inline comment',
  ].join('\n');
  assert.deepEqual(
    scrub.inspect(samples, {}),
    [
      { line: 1, kind: 'absolute-path' },
      { line: 2, kind: 'absolute-path' },
      { line: 3, kind: 'absolute-path' },
    ],
  );
});

test('adversarial: lowercase device drive path is flagged while named pipe stays unflagged', () => {
  const slash = String.fromCharCode(92);
  const samples = [
    slash.repeat(2) + ['.', 'c:', 'synthetic', 'a.txt'].join(slash),
    slash.repeat(2) + ['?', 'd:', 'synthetic', 'b.txt'].join(slash),
    slash.repeat(2) + ['.', 'pipe', 'custom-pipe'].join(slash),
  ].join('\n');
  assert.deepEqual(
    scrub.inspect(samples, {}),
    [
      { line: 1, kind: 'absolute-path' },
      { line: 2, kind: 'absolute-path' },
    ],
  );
});

test('adversarial: invalid owner, reviewer, and level enums report exact file:line', t => {
  const { dir, cli } = makeRepo(t);
  writeCard(dir, 'T-031', { owner: 'bot' });
  writeCard(dir, 'T-032', { reviewer: 'nobody' });
  writeCard(dir, 'T-033', { level: 'L9' });
  const result = cli('board');
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /T-031\s+INVALID[^\n]*T-031\.md:4: invalid owner/);
  assert.match(result.log, /T-032\s+INVALID[^\n]*T-032\.md:5: invalid reviewer/);
  assert.match(result.log, /T-033\s+INVALID[^\n]*T-033\.md:6: invalid level/);
});

test('adversarial: unknown front-matter field reports exact file:line', t => {
  const { dir, cli } = makeRepo(t);
  writeCard(dir, 'T-034');
  const cardFile = path.join(dir, 'agents/tasks/T-034.md');
  fs.writeFileSync(cardFile, fs.readFileSync(cardFile, 'utf8').replace('status: "OPEN"', 'priority: "P0"\nstatus: "OPEN"'));
  const result = cli('board');
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /T-034\s+INVALID[^\n]*T-034\.md:8: unknown field priority/);
});

test('adversarial: non-task-ID depends_on entries are rejected with line number', t => {
  const { dir, cli } = makeRepo(t);
  writeCard(dir, 'T-035', { depends_on: ['bad-id'] });
  const result = cli('board');
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /T-035\s+INVALID[^\n]*T-035\.md:7: depends_on must be an array of task IDs/);
});

test('adversarial: duplicate field with identical value is rejected at second occurrence', t => {
  const { dir, cli } = makeRepo(t);
  writeCard(dir, 'T-036');
  const cardFile = path.join(dir, 'agents/tasks/T-036.md');
  fs.writeFileSync(cardFile, fs.readFileSync(cardFile, 'utf8').replace('status: "OPEN"', 'status: "OPEN"\nstatus: "OPEN"'));
  const result = cli('board');
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /T-036\s+INVALID[^\n]*T-036\.md:9: duplicate field status/);
});
