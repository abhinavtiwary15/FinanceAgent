// Permanent regression suite incorporating Codex's T-011 independent probes.
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const probePath = path.resolve(__dirname, '../../agents/evidence/T-011/codex-probes.cjs');
if (!fs.existsSync(probePath)) {
  test('ollama-probes suite requires omitted agents/evidence/T-011/codex-probes.cjs', t => {
    t.skip('Skipped in public export: requires omitted agents/evidence/T-011/codex-probes.cjs.');
  });
} else {
  require(probePath);
}
