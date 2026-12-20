const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const readmePath = path.join(root, 'README.md');
const pkgPath = path.join(root, 'package.json');
const registerPath = path.join(root, 'docs/verification-register.md');
const releaseNotesPath = path.join(root, 'docs/release/release-notes-v1.md');
const verifyExportEvidencePath = path.join(root, 'agents/evidence/T-073/verify-export.txt');
const isPrivateCheckout = fs.existsSync(path.join(root, 'scripts/make-public-export.cjs'));

function parseRegisterStatuses(markdown) {
  const map = new Map();
  const counts = { VERIFIED: 0, UNVERIFIED: 0, BLOCKED: 0 };
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^\|\s*(V\d{2})\s*\|\s*[^|]+\|\s*[^|]+\|\s*(VERIFIED|UNVERIFIED|BLOCKED)\s*\|/);
    if (match) {
      map.set(match[1], match[2]);
      counts[match[2]] += 1;
    }
  }
  return { map, counts };
}

function parseVerifyExportTable(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\|\s*([^|]+?)\s*\|\s*(PASS|FAIL|SKIP)\s*\|\s*([^|]*?)\s*\|$/);
    if (match && match[1] !== 'Check') {
      rows.push({ check: match[1].trim(), result: match[2].trim(), detail: match[3].trim() });
    }
  }
  return rows;
}

function validateReleaseNotesAgainstEvidence(notes, registerMarkdown, verifyExportRaw) {
  const { map: statuses, counts } = parseRegisterStatuses(registerMarkdown);
  assert.ok(statuses.size >= 39, `Expected >= 39 V-IDs in verification-register.md, got ${statuses.size}`);

  assert.match(notes, /v1\.0\.0/);
  assert.match(notes, /git tag -a v1\.0\.0/);
  assert.match(notes, /Supported Formats/i);
  assert.match(notes, /Known Limitations/i);
  assert.match(notes, /Weakest Areas/i);
  assert.match(notes, /v1\.1/i);
  assert.match(notes, /SQL fix is merged/i);
  assert.doesNotMatch(notes, /fix unmerged/i);

  const summaryPattern = new RegExp(
    `\\*\\*${counts.VERIFIED}\\*\\*\\s+register items are\\s+\`VERIFIED\`,\\s+\\*\\*${counts.UNVERIFIED}\\*\\*\\s+are\\s+\`UNVERIFIED\`,\\s+and\\s+\\*\\*${counts.BLOCKED}\\*\\*\\s+are\\s+\`BLOCKED\``
  );
  assert.match(notes, summaryPattern, 'Release notes summary counts must exactly match verification-register.md');

  for (const [id, status] of statuses.entries()) {
    const rowPattern = new RegExp(`\\|\\s*${id}\\b[^\\n]*\\|\\s*${status}\\s*\\|`);
    assert.match(notes, rowPattern, `Expected ${id} to be recorded with status ${status} in release-notes-v1.md`);
  }

  const commitMatch = verifyExportRaw.match(/Source commit\s+([0-9a-f]{7,40})\b/i);
  assert.ok(commitMatch, 'verify-export raw output must record Source commit');
  const fullCommit = commitMatch[1].toLowerCase();
  const shortCommit = fullCommit.slice(0, 7);
  const visibleNotes = notes
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[ \t]*```[^\n]*\r?\n[\s\S]*?^[ \t]*```[ \t]*$/gm, '')
    .replace(/^[ \t]*~~~[^\n]*\r?\n[\s\S]*?^[ \t]*~~~[ \t]*$/gm, '');
  const sectionMatches = [...visibleNotes.matchAll(/^##\s+`npm run verify-export`\s+Results\s*\r?\n([\s\S]*?)(?=^##\s+|(?![\s\S]))/gm)];
  assert.equal(
    sectionMatches.length,
    1,
    `release-notes-v1.md must have exactly one top-level \`npm run verify-export\` Results section (found ${sectionMatches.length})`
  );
  const verifySection = sectionMatches[0][1];
  const citedMatches = [...verifySection.matchAll(/^Recorded from `agents\/evidence\/T-073\/verify-export\.txt` on source commit `([0-9a-f]{7,40})`:\s*$/gim)];
  assert.equal(
    citedMatches.length,
    1,
    `release-notes-v1.md verify-export section must have exactly one source commit citation (found ${citedMatches.length})`
  );
  const citedCommit = citedMatches[0][1].toLowerCase();
  assert.ok(
    fullCommit.startsWith(citedCommit),
    `release-notes-v1.md source commit citation (${citedCommit}) must match recorded verify-export commit ${shortCommit}`
  );

  const rawRows = parseVerifyExportTable(verifyExportRaw);
  const notesRows = parseVerifyExportTable(notes);
  assert.ok(rawRows.length >= 10, `Expected >= 10 verify-export rows in raw output, got ${rawRows.length}`);
  assert.deepEqual(
    notesRows.map(r => `${r.check}:${r.result}`),
    rawRows.map(r => `${r.check}:${r.result}`),
    'release-notes-v1.md verify-export table must match raw verify-export output check-for-check'
  );
}

test('README.md preserves contributors, version 1.0.0, and honest installer status', () => {
  const readme = fs.readFileSync(readmePath, 'utf8');
  const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const holderMatch = license.match(/Copyright \(c\) \d{4} (.+?) and FinAgent contributors/);

  assert.equal(pkg.version, '1.0.0');
  assert.ok(holderMatch, 'LICENSE must declare primary copyright holder');
  assert.match(readme, /## Contributors/);
  assert.ok(readme.includes(holderMatch[1]), 'README.md Contributors must include primary copyright holder');
  assert.match(readme, /Kriti\s*\(`Kriti-here`\)/);
  assert.match(readme, /No\s+trusted signed release installer has been verified\./);
  assert.doesNotMatch(readme, /\]\(docs\/(?:release|known-limitations|operations|evaluation|release-checklist|HOMINGO_SUBMISSION|privacy\/README)/);
});

test('release-notes-v1.md matches verification-register counts/statuses and recorded verify-export output', {
  skip: isPrivateCheckout ? false : 'docs/release is excluded from public export',
}, () => {
  assert.ok(fs.existsSync(releaseNotesPath), 'docs/release/release-notes-v1.md must exist');
  assert.ok(fs.existsSync(verifyExportEvidencePath), 'agents/evidence/T-073/verify-export.txt must exist');

  const notes = fs.readFileSync(releaseNotesPath, 'utf8');
  const register = fs.readFileSync(registerPath, 'utf8');
  const verifyExportRaw = fs.readFileSync(verifyExportEvidencePath, 'utf8');

  validateReleaseNotesAgainstEvidence(notes, register, verifyExportRaw);

  // Mutation checks: wrong verified count (999) and mismatched Docker status must fail
  const wrongCountNotes = notes.replace(/\*\*\d+\*\*\s+register items are\s+`VERIFIED`/, '**999** register items are `VERIFIED`');
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(wrongCountNotes, register, verifyExportRaw),
    /summary counts must exactly match/i
  );

  const dockerFlipNotes = notes.includes('| Docker image build | PASS |')
    ? notes.replace('| Docker image build | PASS |', '| Docker image build | SKIP |')
    : notes.replace('| Docker image build | SKIP |', '| Docker image build | PASS |');
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(dockerFlipNotes, register, verifyExportRaw),
    /verify-export table must match raw verify-export output/i
  );

  const realShort = verifyExportRaw.match(/Source commit\s+([0-9a-f]{7,40})\b/i)[1].slice(0, 7);
  const wrongCommitCitationNotes =
    notes.replace(/source commit `[0-9a-f]{7,40}`/i, 'source commit `0000000`') +
    `\n<!-- stray commit ${realShort} -->`;
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(wrongCommitCitationNotes, register, verifyExportRaw),
    /source commit citation.*must match/i
  );

  const commentSpoofNotes =
    `<!-- source commit \`${realShort}\` -->\n` +
    notes.replace(/Recorded from `agents\/evidence\/T-073\/verify-export\.txt` on source commit `[0-9a-f]{7,40}`:/,
      'Recorded from `agents/evidence/T-073/verify-export.txt` on source commit `0000000`:');
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(commentSpoofNotes, register, verifyExportRaw),
    /source commit citation.*must match/i
  );

  const proseSpoofNotes =
    notes
      .replace('## Verification Status', `Earlier note referencing source commit \`${realShort}\`.\n\n## Verification Status`)
      .replace(/Recorded from `agents\/evidence\/T-073\/verify-export\.txt` on source commit `[0-9a-f]{7,40}`:/,
        'Recorded from `agents/evidence/T-073/verify-export.txt` on source commit `0000000`:');
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(proseSpoofNotes, register, verifyExportRaw),
    /source commit citation.*must match/i
  );

  const duplicateCitationNotes = notes.replace(
    `Recorded from \`agents/evidence/T-073/verify-export.txt\` on source commit \`${realShort}\`:`,
    `Recorded from \`agents/evidence/T-073/verify-export.txt\` on source commit \`${realShort}\`:\nRecorded from \`agents/evidence/T-073/verify-export.txt\` on source commit \`0000000\`:`
  );
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(duplicateCitationNotes, register, verifyExportRaw),
    /must have exactly one source commit citation/i
  );

  const fakeSection = `## \`npm run verify-export\` Results\n\nRecorded from \`agents/evidence/T-073/verify-export.txt\` on source commit \`${realShort}\`:\n`;
  const spoofedRealNotes = notes.replace(
    /Recorded from `agents\/evidence\/T-073\/verify-export\.txt` on source commit `[0-9a-f]{7,40}`:/,
    'Recorded from `agents/evidence/T-073/verify-export.txt` on source commit `0000000`:'
  );

  const commentSectionSpoofNotes = `<!--\n${fakeSection}\n-->\n` + spoofedRealNotes;
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(commentSectionSpoofNotes, register, verifyExportRaw),
    /source commit citation.*must match/i
  );

  const fencedSectionSpoofNotes = spoofedRealNotes.replace(
    '## Verification Status',
    `\`\`\`markdown\n${fakeSection}\`\`\`\n\n## Verification Status`
  );
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(fencedSectionSpoofNotes, register, verifyExportRaw),
    /source commit citation.*must match/i
  );

  const duplicateSectionNotes = notes + `\n\n${fakeSection}`;
  assert.throws(
    () => validateReleaseNotesAgainstEvidence(duplicateSectionNotes, register, verifyExportRaw),
    /must have exactly one.*verify-export.*Results section/i
  );
});
