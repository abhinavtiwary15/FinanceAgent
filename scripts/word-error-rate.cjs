const fs = require('node:fs');

function words(text) {
  return text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}

function wordErrorRate(reference, transcript) {
  const expected = words(reference);
  const observed = words(transcript);
  if (!expected.length) throw new Error('The reference must contain at least one word.');

  let previous = Array.from({ length: observed.length + 1 }, (_, i) => i);
  for (const [i, word] of expected.entries()) {
    const row = [i + 1];
    for (const [j, candidate] of observed.entries()) {
      row.push(Math.min(
        previous[j + 1] + 1,
        row[j] + 1,
        previous[j] + Number(word !== candidate),
      ));
    }
    previous = row;
  }
  const edits = previous[observed.length];
  return { edits, referenceWords: expected.length, wer: edits / expected.length };
}

if (require.main === module) {
  const [reference, transcript, ...extra] = process.argv.slice(2);
  try {
    if (!reference || !transcript || extra.length) throw new Error('Usage: node scripts/word-error-rate.cjs REFERENCE.txt TRANSCRIPT.txt');
    const result = wordErrorRate(fs.readFileSync(reference, 'utf8'), fs.readFileSync(transcript, 'utf8'));
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { wordErrorRate };

