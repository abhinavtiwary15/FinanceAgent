/** @param {unknown} value */
export function csvCell(value) {
  const text = value == null ? '' : String(value);
  const safe = typeof value !== 'number' && /^[\s\uFEFF]*[=+\-@\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

const ledgerColumns = [
  'client_gstin', 'vendor_gstin', 'vendor_name', 'invoice_number', 'pr_invoice_date', 'b_invoice_date',
  'filing_period', 'mismatch_type', 'risk_label', 'pr_taxable_value', 'b_taxable_value',
  'pr_total_itc_claimed', 'b_itc_available', 'itc_variance', 'itc_at_risk', 'reconciliation_id', 'snapshot_at', 'snapshot_total', 'snapshot_source',
];

/**
 * @param {Record<string, unknown>[]} rows
 * @param {{snapshot_at: string, total: number, source: string}} snapshot
 */
export function ledgerCsv(rows, snapshot) {
  return '\uFEFF' + [ledgerColumns.map(csvCell).join(','), ...rows.map(row => {
    const values = { ...row, snapshot_at: snapshot.snapshot_at, snapshot_total: snapshot.total, snapshot_source: snapshot.source };
    return ledgerColumns.map(column => csvCell(/** @type {Record<string, unknown>} */ (values)[column])).join(',');
  })].join('\r\n') + '\r\n';
}

/** @param {{data?: any, source?: string, error?: string}} result */
export function requireSnapshot(result) {
  if (result.source === 'demo') throw new Error('Demo exports are disabled.');
  if (result.error) throw new Error(result.error);
  const snapshot = result.data;
  if (!snapshot || !Number.isFinite(Date.parse(snapshot.snapshot_at)) ||
    !Number.isSafeInteger(snapshot.total) || snapshot.total < 0 || !snapshot.source || !snapshot.data ||
    (Array.isArray(snapshot.data.rows) && snapshot.data.rows.length !== snapshot.total)) {
    throw new Error('Export snapshot is unavailable or incomplete.');
  }
  return snapshot;
}

/** @param {Blob} blob @param {string} filename */
export function downloadFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const element = document.createElement('a');
  element.href = url;
  element.download = filename;
  element.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** @param {string} text @param {string} filename */
export function downloadCsv(text, filename) {
  downloadFile(new Blob([text], { type: 'text/csv;charset=utf-8' }), filename);
}
