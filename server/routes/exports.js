const { isDemoMode, isVercel } = require('../config/env');
const { forbidden } = require('../middleware/access');
const { MAX_ROWS, sendSnapshot } = require('../services/export-snapshot');

function createExportHandlers({ reconciliation, imports }) {
  const localImportBlocked = res => res.status(409).json({
    error: 'The latest local import needs review. Open Import exceptions to inspect it.',
    code: 'LOCAL_IMPORT_BLOCKED',
  });

  return {
    exportSnapshot: async (req, res) => {
      const { type } = req.inputs;
      if (isDemoMode()) return res.status(403).json({ error: 'Demo exports are disabled.' });
      if (!type) return res.status(400).json({ error: 'An export type is required.' });
      const useLocal = req.inputs.source === 'local' ||
        (!req.query.source && !reconciliation.project && !isVercel());
      if (useLocal) {
        const local = type === 'quality' ? null : imports.reconciliationSnapshot(req);
        if (local?.blocked) return localImportBlocked(res);
        const records = type === 'quality' ? imports.qualitySnapshot(req) : local?.rows;
        if (!records) return req.inputs.source === 'local' ? forbidden(res) : reconciliation.unavailable(res);
        const rows = type === 'quality' ? records : reconciliation.filterLocalRows(records, req.inputs);
        return sendSnapshot(res, type, rows, new Date().toISOString(), 'imported_locally');
      }
      const bq = reconciliation.getBigQueryClient();
      if (!bq) return reconciliation.unavailable(res);
      const { where, params } = reconciliation.reconciliationFilter(req);
      let select = `SELECT ${reconciliation.columns('reconciliation_risk_ranked')} FROM ${reconciliation.rankedView} ${where} ORDER BY ${reconciliation.ORDER}`;
      if (type === 'quality') {
        if (req.inputs.risk_label || req.inputs.mismatch_type || req.inputs.search || req.inputs.exclude_clean) {
          return res.status(400).json({ error: 'Quality exports accept only a client scope.' });
        }
        select = `SELECT ${reconciliation.columns('data_quality_flags')} FROM ${reconciliation.tableName('data_quality_flags')} ${where}
          ORDER BY client_gstin, reconciliation_id`;
      } else if (type === 'summary') {
        select = `SELECT client_gstin, filing_period, mismatch_type, risk_label,
          COUNT(*) AS record_count, SUM(itc_at_risk) AS total_itc_at_risk FROM ${reconciliation.rankedView} ${where}
          GROUP BY client_gstin, filing_period, mismatch_type, risk_label
          ORDER BY client_gstin, filing_period, mismatch_type, risk_label`;
      } else if (type === 'compliance') {
        select = `SELECT vendor_gstin, MIN(vendor_name) AS vendor_name, COUNT(*) AS total_invoices,
          COUNTIF(mismatch_type = 'CLEAN_MATCH') AS clean_matches, COUNTIF(mismatch_type = 'MISSING_IN_2B') AS missing_in_2b,
          ROUND(SUM(itc_at_risk), 2) AS total_itc_at_risk,
          ROUND(100 * SAFE_DIVIDE(COUNTIF(mismatch_type = 'CLEAN_MATCH'), COUNT(*)), 1) AS match_rate
          FROM ${reconciliation.rankedView} ${where} GROUP BY vendor_gstin ORDER BY total_itc_at_risk DESC, vendor_gstin`;
      }
      try {
        const [[snapshot]] = await reconciliation.readQuery(bq, {
          query: `SELECT CURRENT_TIMESTAMP() AS snapshot_at,
            ARRAY(${select.replace(/^SELECT /, 'SELECT AS STRUCT ')} LIMIT @export_limit) AS rows`,
          params: { ...params, export_limit: MAX_ROWS + 1 },
        });
        if (!snapshot?.snapshot_at || !Array.isArray(snapshot.rows)) return reconciliation.unavailable(res);
        return sendSnapshot(res, type, snapshot.rows.map(reconciliation.formatBqRow), reconciliation.formatBqRow(snapshot).snapshot_at);
      } catch {
        return reconciliation.unavailable(res);
      }
    },
  };
}

function registerExportRoutes(routes, deps) {
  const h = createExportHandlers(deps);
  routes.get('/exports', h.exportSnapshot);
}

module.exports = { createExportHandlers, registerExportRoutes };
