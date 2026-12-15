const heads = ['igst', 'cgst', 'sgst_utgst', 'cess'];

function installGstr3bChecks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS close_gstr3b_checks (
    period_id TEXT NOT NULL REFERENCES close_periods(id),
    revision INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (period_id, revision)
  )`);
}

function readGstr3bCheck(db, periodId) {
  const row = db.prepare(`SELECT payload FROM close_gstr3b_checks WHERE period_id = ?
    ORDER BY revision DESC LIMIT 1`).get(periodId);
  return row ? JSON.parse(row.payload) : null;
}

function paise(value) {
  const negative = value.startsWith('-');
  const [whole, fractional = ''] = (negative ? value.slice(1) : value).split('.');
  const amount = Number(whole) * 100 + Number(fractional.padEnd(2, '0'));
  return negative && amount !== 0 ? -amount : amount;
}

function recordGstr3bCheck({ db, period, user, input, now }) {
  const previous = readGstr3bCheck(db, period.id);
  const revision = previous?.revision ?? 0;
  if (revision !== input.expected_revision) {
    return { status: 409, body: { error: 'The GSTR-3B cross-check changed. Reload it before updating.' } };
  }
  const reference = input.source_reference.trim();
  if (!reference) return { status: 400, body: { error: 'Enter a reference for the portal figures.' } };
  const entries = heads.map(head => {
    const portal_paise = paise(input.portal[head]);
    const return_paise = paise(input.reported[head]);
    return { head, portal_paise, return_paise, difference_paise: return_paise - portal_paise };
  });
  const note = (input.note ?? '').trim();
  if (entries.some(entry => entry.difference_paise !== 0) && !note) {
    return { status: 422, body: { error: 'Record the reason for the difference before saving.' } };
  }
  const record = { revision: revision + 1, table: '4(A)(5)', source: 'reviewer_entered', source_reference: reference,
    return_status: input.return_status, recorded_by: user, recorded_at: new Date(now()).toISOString(), entries, note };
  db.prepare('INSERT INTO close_gstr3b_checks VALUES (?, ?, ?)').run(period.id, record.revision, JSON.stringify(record));
  return { status: 201, body: record };
}

module.exports = { installGstr3bChecks, readGstr3bCheck, recordGstr3bCheck };
