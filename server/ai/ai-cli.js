const { readFileSync } = require('node:fs');
const { createAiService } = require('./aiService');

async function main() {
  const kind = process.argv[2];
  const payload = JSON.parse(readFileSync(0, 'utf8') || '[]');
  const batch = Array.isArray(payload);
  const records = batch ? payload : [payload];
  const ai = createAiService({ cacheRecords: false });
  const results = [];
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Invalid record');
    const draft = kind === 'communication';
    const type = draft ? record.draft_type || 'vendor' : 'explanation';
    const lang = record.lang || 'en';
    if (!['vendor', 'client', 'explanation'].includes(type) || !['en', 'hi'].includes(lang)) throw new Error('Invalid options');
    const result = await ai.generate(record, type, lang);
    if (!batch) {
      console.log(JSON.stringify(result));
      return;
    }
    const id = record.reconciliation_id || record.match_id || record.invoice_id || record.gstr2b_id ||
      `${record.invoice_number ?? 'unknown'}_${record.vendor_gstin ?? 'unknown'}`;
    results.push([draft ? `${id}:${type}:${lang}` : id, result]);
  }
  console.log(JSON.stringify(Object.fromEntries(results)));
}

main().catch(() => {
  console.error('AI CLI could not process the supplied JSON.');
  process.exitCode = 1;
});
