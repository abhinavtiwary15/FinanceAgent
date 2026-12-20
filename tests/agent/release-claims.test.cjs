const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '../..');

const REPO_ONLY_STALE_CHECKS = [
  ['docs/evaluation.md', /Running `scripts\/check-providers\.cjs` against `gemini-3\.5-flash-lite` \(now the default `GEMINI_MODEL`\) returned/],
  ['docs/evaluation.md', /Zero MCP servers are used\./],
  ['docs/evaluation.md', /Without a working `GEMINI_API_KEY`, investigations use deterministic rule-based fallback\./],
  ['docs/HOMINGO_SUBMISSION.md', /When Gemini or Gmail are unavailable or unconfigured \(including in the bundled demo\)/],
  ['docs/HOMINGO_SUBMISSION.md', /live open-mode `MISSING_IN_2B` investigation completed all 5 steps from live `gemini`/],
  ['docs/HOMINGO_SUBMISSION.md', /Live Gemini verified against `gemini-3\.5-flash-lite` via `x-goog-api-key`/],
  ['docs/HOMINGO_SUBMISSION.md', /is populated and verified read-only via Application Default Credentials when `BIGQUERY_PROJECT_ID` is configured/],
  ['docs/known-limitations.md', /supplies a network-free local stub until T-011/],
  ['docs/operations.md', /\*\*Gemini \(`gemini-3\.5-flash-lite` live verified\):\*\*/],
  ['docs/privacy/README.md', /unmerged Ollama work are outside this inventory/],
  ['docs/release-checklist.md', /T-010 supplies a local stub until T-011/],
];

const REPO_ONLY_DOCS = [
  'docs/evaluation.md',
  'docs/HOMINGO_SUBMISSION.md',
  'docs/known-limitations.md',
  'docs/operations.md',
  'docs/privacy/README.md',
  'docs/release-checklist.md',
];

function isPrivateCheckout(rootDir) {
  return fs.existsSync(path.join(rootDir, 'agents'));
}

function readRequired(rootDir, relPath) {
  const full = path.join(rootDir, relPath);
  assert.ok(fs.existsSync(full), `Missing audited file in private checkout: ${relPath}`);
  return fs.readFileSync(full, 'utf8');
}

function checkHackathonLeftovers(rootDir, t) {
  if (!isPrivateCheckout(rootDir)) {
    t.skip('Public export omits private docs/release and claimsHold docs');
    return;
  }
  const operations = readRequired(rootDir, 'docs/operations.md');
  assert.doesNotMatch(operations, /judge\/evaluation/i);
  assert.match(operations, /synthetic demo\/evaluation workspaces/);

  const leftovers = readRequired(rootDir, 'docs/release/hackathon-leftovers.md');
  assert.doesNotMatch(leftovers, /replace with `synthetic demo\/evaluation workspaces` when cleared/i);
  assert.doesNotMatch(leftovers, /Keep until a new deployment URL is provisioned/i);
  assert.match(leftovers, /try:demo/);
}

function checkRepoOnlyClaims(rootDir, t) {
  if (!isPrivateCheckout(rootDir)) {
    t.skip('Public export omits private docs/release and claimsHold docs');
    return;
  }
  for (const [relPath, stalePattern] of REPO_ONLY_STALE_CHECKS) {
    const content = readRequired(rootDir, relPath);
    assert.doesNotMatch(content, stalePattern, `${relPath} still contains stale claim: ${stalePattern}`);
  }

  const audit = readRequired(rootDir, 'docs/release/claims-audit.md');
  const falseOrOverstated = audit
    .split(/\r?\n/)
    .filter(line => REPO_ONLY_DOCS.some(doc => line.includes(`[${doc}:`)) && /\| (FALSE|OVERSTATED) /.test(line));
  assert.equal(falseOrOverstated.length, 0, 'claims-audit.md still has unclosed repo-only FALSE/OVERSTATED rows');
}

test('user-facing demo links do not point to stale Render build', () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
  const brandMjs = fs.readFileSync(path.join(repoRoot, 'src/shared/brand.mjs'), 'utf8');
  const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
  const testerGuide = fs.readFileSync(path.join(repoRoot, 'docs/tester-guide.md'), 'utf8');

  assert.doesNotMatch(indexHtml, /finagent-demo\.onrender\.com/i);
  assert.doesNotMatch(brandMjs, /finagent-demo\.onrender\.com/i);
  assert.doesNotMatch(readme, /finagent-demo\.onrender\.com/i);
  assert.match(readme, /npm run demo:agent/);
  assert.match(testerGuide, /npm\.cmd run try:demo/);
});

test('hackathon leftovers remaining rows are resolved in private repo', t => {
  checkHackathonLeftovers(repoRoot, t);
});

test('repo-only FALSE and OVERSTATED claims from claims-audit are closed with evidenced wording', t => {
  checkRepoOnlyClaims(repoRoot, t);
});

test('mutation checks: missing audited file or blanket fallback wording fails in private checkout, skips only in public export', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-claims-mut-'));
  try {
    // 1. Public export fixture (no agents/ dir): skips explicitly without failing
    let skippedReason = null;
    checkRepoOnlyClaims(tmpDir, { skip(reason) { skippedReason = reason; } });
    assert.ok(skippedReason && skippedReason.includes('Public export'), 'Expected explicit skip in public export');

    // 2. Private checkout fixture (agents/ dir present) with missing audited file: must fail
    fs.mkdirSync(path.join(tmpDir, 'agents'), { recursive: true });
    assert.throws(
      () => checkRepoOnlyClaims(tmpDir, { skip() { throw new Error('must not skip in private checkout'); } }),
      /Missing audited file in private checkout/,
    );

    // 3. Private checkout fixture with blanket fallback wording in docs/evaluation.md: must fail
    for (const relPath of [...REPO_ONLY_DOCS, 'docs/release/claims-audit.md']) {
      const target = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'clean placeholder\n', 'utf8');
    }
    fs.writeFileSync(
      path.join(tmpDir, 'docs/evaluation.md'),
      'Without a working `GEMINI_API_KEY`, investigations use deterministic rule-based fallback.\n',
      'utf8',
    );
    assert.throws(
      () => checkRepoOnlyClaims(tmpDir, { skip() { throw new Error('must not skip'); } }),
      /still contains stale claim/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
