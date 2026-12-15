const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');

test('adversarial tester-kit: guide labels unverified allowances, empty-Python install, and managed-browser warning as estimates/UNVERIFIED', () => {
  const guide = fs.readFileSync(path.join(root, 'docs/tester-guide.md'), 'utf8');
  assert.match(guide, /estimated 15 minutes, UNVERIFIED/);
  assert.match(guide, /estimated 30 minutes, UNVERIFIED/);
  assert.match(guide, /empty-Python installation is \*\*UNVERIFIED\*\*/);
  assert.match(guide, /enterprise-managed browser continuation is \*\*UNVERIFIED\*\*/);
});

test('adversarial tester-kit: try-office enforces loopback, free-port check, strict temp-dir cleanup guard, and no key/cert printing', () => {
  const officePs1 = fs.readFileSync(path.join(root, 'scripts/try-office.ps1'), 'utf8');
  assert.match(officePs1, /Test-OfficePort/);
  assert.match(officePs1, /ConnectAsync\('127\.0\.0\.1', \$Port\)/);
  assert.match(officePs1, /\$trial\.Parent\.FullName -eq \$tempParent -and \$trial\.Name\.StartsWith\('finagent-tester-'\)/);
  assert.doesNotMatch(officePs1, /Write-Host.*\$(?:cert|key)\b/);
  assert.match(officePs1, /Keep these codes and keys out of logs and screenshots\./);
});

test('adversarial tester-kit: acceptance-kit SHA256SUMS.txt verifies cleanly and detects a 1-byte tamper', () => {
  const kitDir = path.join(root, 'docs/acceptance-kit');
  const manifest = fs.readFileSync(path.join(kitDir, 'SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/);
  assert.equal(manifest.length, 7);
  for (const line of manifest) {
    const match = /^([A-Fa-f0-9]{64})\s+\*?([\w.-]+)$/.exec(line);
    assert.ok(match, 'Invalid manifest line: ' + line);
    const actual = createHash('sha256').update(fs.readFileSync(path.join(kitDir, match[2]))).digest('hex');
    assert.equal(actual, match[1].toLowerCase(), 'Hash mismatch for ' + match[2]);
  }
  const tampered = Buffer.concat([fs.readFileSync(path.join(kitDir, 'gstr2b-initial.json')), Buffer.from(' ')]);
  const tamperedHash = createHash('sha256').update(tampered).digest('hex');
  assert.notEqual(tamperedHash, manifest.find(l => l.includes('gstr2b-initial.json')).slice(0, 64).toLowerCase());
});

test('adversarial tester-kit: try-demo redacts raw synthetic state directory path from console output', () => {
  const demoPs1 = fs.readFileSync(path.join(root, 'scripts/try-demo.ps1'), 'utf8');
  assert.match(demoPs1, /if \(\$_ -like 'Synthetic state directory:\*'\)/);
  assert.match(demoPs1, /Write-Host 'Synthetic demo uses a temporary workspace\.'/);
});
