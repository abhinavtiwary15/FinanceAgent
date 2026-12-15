const { isDemoMode, isVercel } = require('../config/env');
const { forbidden } = require('../middleware/access');
const { benchmark } = require('../middleware/demo-guards');

function createAnalyticsHandlers({ reconciliation }) {
  return {
    getRiskByClient: async (req, res) => {
      if (req.inputs.source === 'local' || (!isDemoMode() && !reconciliation.project && !isVercel())) {
        const localRows = reconciliation.localAnalyticsRows(req);
        if (localRows === null) return req.inputs.source === 'local' ? forbidden(res) : reconciliation.unavailable(res);
        return res.json(reconciliation.summarizeByClient(localRows));
      }
      const bq = reconciliation.getBigQueryClient();
      if (bq) {
        try {
          const [rows] = await reconciliation.readQuery(bq, {
            query: `
              SELECT
                client_gstin,
                COUNT(*)                                              AS total_invoices,
                COUNTIF(risk_label IN ('CRITICAL','HIGH'))           AS risk_count,
                ROUND(SUM(itc_at_risk), 2)                          AS total_itc_at_risk,
                COUNTIF(mismatch_type = 'MISSING_IN_2B')            AS missing_in_2b,
                COUNTIF(mismatch_type = 'AMOUNT_MISMATCH')          AS amount_mismatch,
                COUNTIF(mismatch_type = 'TIMING_DIFFERENCE')        AS timing_diff,
                COUNTIF(mismatch_type = 'DUPLICATE_CLAIM')          AS duplicate
              FROM ${reconciliation.tableName('reconciliation_risk_ranked')}
              WHERE ${reconciliation.scope}
              GROUP BY client_gstin
              ORDER BY total_itc_at_risk DESC
            `,
            params: reconciliation.paramsFor(req),
          });
          return res.json(rows.map(reconciliation.formatBqRow));
        } catch {
          console.warn('[/api/analytics/risk-by-client] BQ failed:');
        }
      }
      if (!isDemoMode()) return reconciliation.unavailable(res);
      return res.json(reconciliation.summarizeByClient(reconciliation.fixtures(req, reconciliation.MOCK_RECONCILIATION)));
    },

    getTrend: async (req, res) => {
      const { client_gstin } = req.inputs;
      if (req.inputs.source === 'local' || (!isDemoMode() && !reconciliation.project && !isVercel())) {
        const localRows = reconciliation.localAnalyticsRows(req);
        if (localRows === null) return req.inputs.source === 'local' ? forbidden(res) : reconciliation.unavailable(res);
        return res.json(reconciliation.summarizeTrend(localRows));
      }
      const bq = reconciliation.getBigQueryClient();
      if (bq) {
        try {
          const whereClauses = [reconciliation.scope];
          const params = reconciliation.paramsFor(req);
          if (client_gstin) {
            whereClauses.push('client_gstin = @client_gstin');
            params.client_gstin = client_gstin;
          }
          const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
          const [rows] = await reconciliation.readQuery(bq, {
            query: `
              SELECT
                COALESCE(filing_period, 'No GSTR-2B record') AS filing_period,
                COUNT(*)                                                             AS total_invoices,
                COUNTIF(mismatch_type != 'CLEAN_MATCH')                              AS mismatch_count,
                ROUND(SUM(itc_at_risk), 2)                                           AS total_itc_at_risk,
                COUNTIF(risk_label = 'CRITICAL')                                     AS critical_count,
                COUNTIF(risk_label = 'HIGH')                                         AS high_count
              FROM ${reconciliation.tableName('reconciliation_risk_ranked')}
              ${whereSql}
              GROUP BY filing_period
              ORDER BY (CASE WHEN filing_period IS NULL THEN 1 ELSE 0 END), filing_period ASC
            `,
            params,
          });
          return res.json(rows.map(reconciliation.formatBqRow));
        } catch {
          console.warn('[/api/analytics/trend] BQ failed:');
        }
      }
      if (!isDemoMode()) return reconciliation.unavailable(res);
      return res.json(reconciliation.summarizeTrend(reconciliation.fixtures(req, reconciliation.MOCK_RECONCILIATION)));
    },

    getVendorSummary: async (req, res) => {
      if (req.inputs.source === 'local' || (!isDemoMode() && !reconciliation.project && !isVercel())) {
        const localRows = reconciliation.localAnalyticsRows(req);
        if (localRows === null) return req.inputs.source === 'local' ? forbidden(res) : reconciliation.unavailable(res);
        return res.json(reconciliation.summarizeVendors(localRows));
      }
      const bq = reconciliation.getBigQueryClient();
      if (bq) {
        try {
          const [rows] = await reconciliation.readQuery(bq, {
            query: `
              SELECT
                vendor_gstin,
                MIN(vendor_name) AS vendor_name,
                COUNT(*) AS total_invoices,
                COUNTIF(mismatch_type = 'CLEAN_MATCH') AS clean_matches,
                COUNTIF(mismatch_type = 'MISSING_IN_2B') AS missing_in_2b,
                COUNTIF(mismatch_type = 'AMOUNT_MISMATCH') AS amount_mismatches,
                COUNTIF(mismatch_type = 'TIMING_DIFFERENCE') AS timing_differences,
                COUNTIF(mismatch_type = 'DUPLICATE_CLAIM') AS duplicate_claims,
                ROUND(SUM(itc_at_risk), 2) AS total_itc_at_risk,
                ROUND(100 * SAFE_DIVIDE(COUNTIF(mismatch_type = 'CLEAN_MATCH'), COUNT(*)), 1) AS match_rate
              FROM ${reconciliation.rankedView}
              WHERE ${reconciliation.scope} AND vendor_gstin IS NOT NULL
                ${req.inputs.client_gstin ? 'AND client_gstin = @client_gstin' : ''}
              GROUP BY vendor_gstin
              ORDER BY total_itc_at_risk DESC, vendor_gstin
            `,
            params: reconciliation.paramsFor(req, req.inputs.client_gstin ? { client_gstin: req.inputs.client_gstin } : {}),
          });
          return res.json(rows.map(reconciliation.formatBqRow));
        } catch {
          console.warn('[/api/vendor-summary] BQ failed:');
        }
      }
      if (!isDemoMode()) return reconciliation.unavailable(res);
      return res.json(reconciliation.summarizeVendors(reconciliation.fixtures(req, reconciliation.MOCK_RECONCILIATION)));
    },

    getBenchmark: benchmark,
  };
}

function registerAnalyticsRoutes(routes, deps) {
  const h = createAnalyticsHandlers(deps);
  routes.get('/analytics/risk-by-client', h.getRiskByClient);
  routes.get('/analytics/trend', h.getTrend);
  routes.get('/vendor-summary', h.getVendorSummary);
  routes.get('/benchmark', h.getBenchmark);
}

module.exports = { createAnalyticsHandlers, registerAnalyticsRoutes };
