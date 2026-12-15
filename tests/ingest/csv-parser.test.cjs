const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ingestPurchaseRegisterJs } = require('../../server/ingest/parseFile');

test('C03 preserves valid quoted content and rejects malformed date and decimal values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-csv-'));
  const file = path.join(dir, 'fixture.csv');
  try {
    fs.writeFileSync(file, [
      'Invoice,GSTIN,Taxable,Date,Name',
      'one,27AAAAA0000A1Z5,100,29/02/2024,"O\'Brien\nand Co"',
      'bad-date,27AAAAA0000A1Z5,100,31/02/2024,Vendor',
      'bad-number,27AAAAA0000A1Z5,12foo,01/03/2024,Vendor',
      'infinity,27AAAAA0000A1Z5,Infinity,01/03/2024,Vendor',
    ].join('\n'));
    const result = ingestPurchaseRegisterJs(file, {
      invoice_number: 'Invoice', vendor_gstin: 'GSTIN', taxable_value: 'Taxable', invoice_date: 'Date', vendor_name: 'Name',
    });
    console.log('CSV fixture:', JSON.stringify({ records: result.records, issues: result.issues.map(({invoice_number, field}) => [invoice_number, field]) }));
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].vendor_name, "O'Brien\nand Co");
    assert.equal(result.records[0].invoice_date, '2024-02-29');
    assert.deepEqual(result.issues.map(issue => issue.field), ['invoice_date', 'taxable_value', 'taxable_value']);
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
