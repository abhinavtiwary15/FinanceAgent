const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wordErrorRate } = require('../../scripts/word-error-rate.cjs');

test('WER normalizes case, punctuation and Hindi combining marks', () => {
  assert.deepEqual(wordErrorRate('Please send the draft.', 'PLEASE send the draft'), { edits: 0, referenceWords: 4, wer: 0 });
  assert.deepEqual(wordErrorRate('कृपया रिपोर्ट भेजें।', 'कृपया मसौदा भेजें'), { edits: 1, referenceWords: 3, wer: 1 / 3 });
});

test('WER counts insertions and deletions and rejects an empty reference', () => {
  assert.deepEqual(wordErrorRate('one', 'one two three'), { edits: 2, referenceWords: 1, wer: 2 });
  assert.equal(wordErrorRate('one two', '').wer, 1);
  assert.throws(() => wordErrorRate('।', 'words'), /reference/);
});

test('WER applies NFC, Latin case normalization and punctuation boundaries', () => {
  const result = wordErrorRate('क़लम। CAFÉ — हिन्दी, ठीक?!', 'क़लम cafe\u0301 हिन्दी ठीक');
  assert.deepEqual(result, { edits: 0, referenceWords: 4, wer: 0 });
});
