const MAX_ROWS = 5000;
const MAX_BYTES = 3_500_000;

function snapshotPayload(type, rows, snapshot_at, source = 'bigquery') {
  let total = rows.length;
  let data = { rows };
  if (type === 'summary') {
    const clients = new Map();
    const trend = new Map();
    const counts = new Map();
    total = 0;
    for (const row of rows) {
      const count = Number(row.record_count ?? 1);
      const exposure = Number(row.total_itc_at_risk ?? row.itc_at_risk ?? 0);
      const client = clients.get(row.client_gstin) || {
        client_gstin: row.client_gstin, total_invoices: 0, risk_count: 0, total_itc_at_risk: 0,
      };
      const period = row.local_filing_period || row.filing_period || 'No GSTR-2B period';
      const bucket = trend.get(period) || { filing_period: period, mismatch_count: 0, total_itc_at_risk: 0 };
      total += count;
      client.total_invoices += count;
      if (['CRITICAL', 'HIGH'].includes(row.risk_label)) client.risk_count += count;
      client.total_itc_at_risk += exposure;
      bucket.total_itc_at_risk += exposure;
      if (row.mismatch_type !== 'CLEAN_MATCH') bucket.mismatch_count += count;
      clients.set(row.client_gstin, client);
      trend.set(period, bucket);
      counts.set(row.mismatch_type, count + (counts.get(row.mismatch_type) || 0));
    }
    data = { clients: [...clients.values()], trend: [...trend.values()],
      distribution: [...counts].map(([name, value]) => ({ name, value })) };
  }
  if (type === 'compliance' && source === 'imported_locally') {
    const vendors = new Map();
    for (const row of rows) {
      const vendor = vendors.get(row.vendor_gstin) || {
        vendor_gstin: row.vendor_gstin, vendor_name: row.vendor_name, total_invoices: 0,
        clean_matches: 0, missing_in_2b: 0, total_itc_at_risk: 0,
      };
      vendor.total_invoices++;
      if (row.mismatch_type === 'CLEAN_MATCH') vendor.clean_matches++;
      if (row.mismatch_type === 'MISSING_IN_2B') vendor.missing_in_2b++;
      vendor.total_itc_at_risk += Number(row.itc_at_risk || 0);
      vendors.set(row.vendor_gstin, vendor);
    }
    data = { rows: [...vendors.values()].map(vendor => ({
      ...vendor, match_rate: Math.round(1000 * vendor.clean_matches / vendor.total_invoices) / 10,
    })) };
    total = data.rows.length;
  }
  return { data, snapshot_at, total, source };
}

function sendSnapshot(res, type, rows, snapshot_at, source) {
  const payload = rows.length <= MAX_ROWS && snapshotPayload(type, rows, snapshot_at, source);
  if (!payload || Buffer.byteLength(JSON.stringify(payload)) > MAX_BYTES) {
    return res.status(413).json({ code: 'EXPORT_TOO_LARGE', error: 'Narrow the export scope. The snapshot exceeds the export limit.' });
  }
  return res.json(payload);
}

module.exports = { MAX_ROWS, sendSnapshot };
