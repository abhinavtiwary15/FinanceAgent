const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');

function read(relPath) {
  return fs.readFileSync(path.join(root, relPath), 'utf8');
}

function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

test('every push-to-talk surface in src/ states experimental and draft-only with no accuracy or Hindi-support claim', () => {
  const srcFiles = listFiles(path.join(root, 'src'));
  const surfaces = srcFiles.filter(file => {
    const text = fs.readFileSync(file, 'utf8');
    return /Push to talk|PushToTalk|Local voice dictation|getSpeechStatus/.test(text);
  });
  assert.ok(surfaces.length >= 2, 'Expected PushToTalk and InvoiceDetail surfaces');

  for (const file of surfaces) {
    const rel = path.relative(root, file).replace(/\\/g, '/');
    if (rel === 'src/shared/api.js' || rel === 'src/shared/api-types.d.ts') continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /experimental/i, `${rel} must explicitly state experimental`);
    assert.match(text, /draft[- ]only/i, `${rel} must explicitly state draft-only`);
  }

  const ptt = read('src/shared/PushToTalk.jsx');
  assert.doesNotMatch(ptt, /<option\s+value=["']hi["']>/i, 'PushToTalk must not offer Hindi as a supported dictation option');
  assert.doesNotMatch(ptt, /\b\d+(?:\.\d+)?%\s*(?:accurate|accuracy)\b/i, 'PushToTalk must not claim accuracy');
  assert.doesNotMatch(ptt, /\bWER\b/, 'PushToTalk must not claim WER');
});

test('speech documentation lists measured one-clip data points as one-clip data points with no Hindi-support claim', () => {
  const speechDoc = read('docs/local-speech-setup.md');
  assert.match(speechDoc, /one-clip data points/i);
  assert.match(speechDoc, /0\.733/);
  assert.doesNotMatch(speechDoc, /Session 8b|0\.533|0\.667/);
  assert.match(speechDoc, /no Hindi support is claimed|Hindi dictation is not supported/i);
});
