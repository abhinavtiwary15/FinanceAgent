const { buildContent } = require('../ai/aiService');
const { isDemoMode, isVercel } = require('../config/env');
const { forbidden } = require('../middleware/access');
const { GSTIN, RISK_ORDER } = require('../middleware/read-cache');
const { createReviewStore } = require('../stores/review-store');

function createReviewHandlers({ findInvoice, dataDir, demoMode = isDemoMode }) {
  const reviewStore = createReviewStore({ dataDir, demoMode });

  async function review(req, res) {
    const writing = req.method === 'POST';
    const { reconciliation_id, status, note } = (writing ? req.body : req.query) || {};
    if (typeof reconciliation_id !== 'string' || !reviewStore.idPattern.test(reconciliation_id) ||
        (writing && (!reviewStore.statuses.has(status) || typeof note !== 'string' || note.length > 2000))) {
      return res.status(400).json({ error: 'Invalid reconciliation ID, review status, or note.' });
    }
    try {
      const result = await reviewStore.readOrWriteReview(req, { findInvoice, writing, reconciliation_id, status, note });
      return res.status(result.statusCode).json(result.body);
    } catch {
      return res.status(503).json({ error: 'Could not access durable review storage.', code: 'REVIEW_STORAGE_UNAVAILABLE' });
    }
  }

  return {
    getReview: review,
    saveReview: review,
    reset: reviewStore.reset,
    close: reviewStore.close,
  };
}

function registerReviewRoutes(routes, deps) {
  const h = createReviewHandlers(deps);
  routes.get('/reconciliation/review', h.getReview);
  routes.post('/reconciliation/review', h.saveReview);
  return {
    reset: h.reset,
    close: h.close,
  };
}

function createReconciliationHandlers({ reconciliation, imports, cache, dataDir, sandbox }) {
  let activeDrafts = 0;
  const reviewHandlers = createReviewHandlers({ findInvoice: reconciliation.findInvoice, dataDir, demoMode: isDemoMode });
  const localImportBlocked = res => res.status(409).json({
    error: 'The latest local import needs review. Open Import exceptions to inspect it.',
    code: 'LOCAL_IMPORT_BLOCKED',
  });

  return {
    listClients: async (req, res) => {
      if (sandbox) {
        const localRows = imports.completedRows(req) || [];
        const localSummary = reconciliation.summarizeClients(localRows, imports.qualityFlags(req));
        const seen = new Set(localSummary.map(row => row.client_gstin));
        const combined = [
          ...localSummary,
          ...sandbox.clients.filter(client => !seen.has(client.client_gstin)),
        ];
        return res.json(reconciliation.fixtures(req, combined));
      }
      if (isDemoMode()) return res.json(reconciliation.fixtures(req, reconciliation.MOCK_CLIENTS));
      let bqClients;
      const bq = req.inputs.source === 'local' ? null : reconciliation.getBigQueryClient();
      if (bq) {
        try {
          const [rows] = await reconciliation.readQuery(bq, {
            query: `SELECT ${reconciliation.columns('reconciliation_summary_by_client')} FROM ${reconciliation.tableName('reconciliation_summary_by_client')} WHERE ${reconciliation.scope}`,
            params: reconciliation.paramsFor(req),
          });
          bqClients = reconciliation.fixtures(req, rows.map(reconciliation.normalizeClientRow)).filter(c => Boolean(c.client_gstin));
        } catch {
          console.warn('[/api/clients] BQ failed:');
          return reconciliation.unavailable(res);
        }
      } else if (req.inputs.source === 'local' || (!reconciliation.project && !isVercel())) {
        const localRows = imports.completedRows(req);
        if (localRows === null) {
          if (req.inputs.source === 'local') return forbidden(res);
          bqClients = [];
        } else {
          bqClients = reconciliation.fixtures(req, reconciliation.summarizeClients(localRows, imports.qualityFlags(req)));
        }
      } else {
        return reconciliation.unavailable(res);
      }

      const registered = await reconciliation.clientRegistry.getRegisteredClients(req);
      const registeredByGstin = new Map(registered.map(r => [r.client_gstin, r]));
      const existingGstins = new Set(bqClients.map(c => c.client_gstin));

      const merged = bqClients.map(c => ({
        ...c,
        ...(registeredByGstin.get(c.client_gstin)?.client_name ? { client_name: registeredByGstin.get(c.client_gstin).client_name } : {}),
      }));
      registered.forEach(reg => {
        if (reg.client_gstin && !existingGstins.has(reg.client_gstin)) {
          merged.push({
            client_gstin: reg.client_gstin,
            client_name: reg.client_name || reg.client_gstin,
            total_invoice_count: 0,
            risk_count: 0,
            total_itc_at_risk: 0,
            missing_in_2b_count: 0,
            amount_mismatch_count: 0,
            timing_difference_count: 0,
            duplicate_claim_count: 0,
            missing_in_register_count: 0,
            clean_match_count: 0,
          });
        }
      });

      return res.json(merged.filter(c => Boolean(c.client_gstin)));
    },

    addClient: async (req, res) => {
      const { client_gstin, client_name } = req.body || {};
      if (!client_gstin || typeof client_gstin !== 'string') {
        return res.status(400).json({ error: 'client_gstin is required' });
      }
      const cleanGstin = client_gstin.trim().toUpperCase();
      if (!GSTIN.test(cleanGstin)) {
        return res.status(400).json({ error: 'Invalid GSTIN format.' });
      }
      if (!req.auth.clients.includes(cleanGstin)) return forbidden(res);
      if (client_name !== undefined && (typeof client_name !== 'string' || client_name.length > 160)) {
        return res.status(400).json({ error: 'Client name must be a string of at most 160 characters.' });
      }
      const sanitizedName = reconciliation.clientRegistry.sanitizeClientName(client_name, cleanGstin);
      const registered = await reconciliation.clientRegistry.getRegisteredClients(req);
      if (registered.some(c => c.client_gstin === cleanGstin)) {
        return res.status(409).json({ error: `Client GSTIN ${cleanGstin} is already onboarded.` });
      }

      const newEntry = { client_gstin: cleanGstin, client_name: sanitizedName, createdAt: new Date().toISOString() };
      try {
        const saved = await reconciliation.clientRegistry.saveRegisteredClient({ ...newEntry, tenant: req.auth.tenant });
        if (saved?.conflict) {
          return res.status(409).json({ error: `Client GSTIN ${cleanGstin} is already onboarded.` });
        }
        cache.clear('/api/clients');
        return res.json({ success: true, client: newEntry });
      } catch (err) {
        console.warn('[POST /api/clients] Save failed:');
        return res.status(403).json({ error: err.message });
      }
    },

    listReconciliation: async (req, res) => {
      const { client_gstin, risk_label, mismatch_type, limit, offset, search, exclude_clean } = req.inputs;
      if (req.inputs.source === 'local' || (!isDemoMode() && !reconciliation.project && !isVercel())) {
        const local = imports.reconciliationPage(req, req.inputs);
        if (!local) return req.inputs.source === 'local' ? forbidden(res) : reconciliation.unavailable(res);
        if (local.blocked) return localImportBlocked(res);
        return res.json({
          data: local.data.map(reconciliation.withExplanation),
          total: local.total,
          limit,
          offset,
          source: 'imported_locally',
        });
      }
      if (isDemoMode()) {
        const matching = reconciliation.fixtures(req, reconciliation.MOCK_RECONCILIATION).filter(row =>
          (!client_gstin || row.client_gstin === client_gstin) &&
          (!risk_label || row.risk_label === risk_label) &&
          (!mismatch_type || row.mismatch_type === mismatch_type) &&
          (!exclude_clean || row.mismatch_type !== 'CLEAN_MATCH') &&
          (!search || [row.invoice_number, row.vendor_gstin, row.vendor_name].some(value => value?.toLowerCase().includes(search)))
        ).sort((left, right) => RISK_ORDER.indexOf(left.risk_label) - RISK_ORDER.indexOf(right.risk_label) ||
          right.itc_at_risk - left.itc_at_risk || left.reconciliation_id.localeCompare(right.reconciliation_id));
        return res.json({
          data: matching.slice(offset, offset + limit).map(reconciliation.withExplanation),
          total: matching.length,
          limit,
          offset,
        });
      }
      const bq = reconciliation.getBigQueryClient();
      if (!bq) return reconciliation.unavailable(res);
      const { where, params } = reconciliation.reconciliationFilter(req);
      try {
        const [rows] = await reconciliation.readQuery(bq, {
          query: `SELECT ${reconciliation.columns('reconciliation_risk_ranked')}, COUNT(*) OVER () AS result_count FROM ${reconciliation.rankedView} ${where} ORDER BY ${reconciliation.ORDER} LIMIT @limit OFFSET @offset`,
          params: { ...params, limit, offset },
        });
        let total = rows.length ? Number(reconciliation.formatBqRow(rows[0]).result_count) : 0;
        if (!rows.length && offset > 0) {
          const [[count]] = await reconciliation.readQuery(bq, { query: `SELECT COUNT(*) AS total FROM ${reconciliation.rankedView} ${where}`, params });
          total = Number(reconciliation.formatBqRow(count).total);
        }
        const data = reconciliation.fixtures(req, rows.map(({ result_count, ...row }) => reconciliation.formatBqRow(row)))
          .map(reconciliation.withExplanation);
        return res.json({ data, total, limit, offset });
      } catch {
        console.warn('[reconciliation] BigQuery read failed:');
        return reconciliation.unavailable(res);
      }
    },

    getReconciliationDetail: async (req, res) => {
      try {
        const row = await reconciliation.findInvoice(req, req.inputs.reconciliation_id, {
          includeQuality: !isVercel(), includeArchived: true,
        });
        if (!row) return res.status(404).json({ error: 'Reconciliation record not found.' });
        if (row.flag_type === 'UNKNOWN_AMOUNT' || row.case_evidence_archived) return res.json(row);
        return res.json(reconciliation.withExplanation(row));
      } catch {
        console.warn('[reconciliation/detail] Record lookup failed.');
        return reconciliation.unavailable(res);
      }
    },

    getCommunicationDraft: async (req, res) => {
      const { reconciliation_id, draft_type, lang } = req.inputs;
      let row;
      try {
        row = await reconciliation.findInvoice(req, reconciliation_id);
      } catch {
        console.warn('[communication/draft] Record lookup failed.');
        return reconciliation.unavailable(res);
      }
      if (!row) return res.status(404).json({ error: 'Reconciliation record not found.' });
      const content = buildContent(row, draft_type, lang);
      const respond = result => res.json({
        draft: result.text,
        source: result.source,
        ...(result.fallback_reason && { fallback_reason: result.fallback_reason }),
        provenance: { source: result.source, audience: content.audience },
      });
      if (isDemoMode() || content.audience === 'internal') return respond(content.template);
      if (activeDrafts >= 4) {
        return res.status(429).json({ error: 'Draft generation is busy. Try again shortly.', code: 'DRAFT_BUSY' });
      }
      activeDrafts++;
      try {
        return respond(await reconciliation.ai.generate(row, draft_type, lang, req.auth.tenant));
      } finally {
        activeDrafts--;
      }
    },

    getDataQuality: async (req, res) => {
      if (req.inputs.source === 'local') {
        const localSnapshot = imports.qualitySnapshot(req);
        if (localSnapshot === null) return forbidden(res);
        return res.json({
          data: localSnapshot.map(row => ({ ...row, validation_error: row.validation_error || row.explanation })),
          coverage: 'local_only',
        });
      }
      const localFlags = (imports.qualitySnapshot(req) ?? []).map(row => ({
        ...row, validation_error: row.validation_error || row.explanation,
      }));
      const bq = reconciliation.getBigQueryClient();
      if (bq) {
        try {
          const [rows] = await reconciliation.readQuery(bq, {
            query: `SELECT ${reconciliation.columns('data_quality_flags')} FROM ${reconciliation.tableName('data_quality_flags')} WHERE ${reconciliation.scope}${req.inputs.client_gstin ? ' AND client_gstin = @client_gstin' : ''}`,
            params: reconciliation.paramsFor(req, req.inputs.client_gstin ? { client_gstin: req.inputs.client_gstin } : {}),
          });
          const dbFlags = reconciliation.fixtures(req, rows.map(reconciliation.formatBqRow));
          return res.json([...dbFlags, ...localFlags]);
        } catch {
          console.warn('[/api/data-quality] BQ failed:');
        }
      }
      if (isDemoMode()) return res.json(reconciliation.fixtures(req, reconciliation.MOCK_DATA_QUALITY_FLAGS));
      if (!reconciliation.project && req.query.source !== 'bigquery') {
        return res.json({ data: localFlags, coverage: 'local_only' });
      }
      return reconciliation.unavailable(res);
    },

    getReview: reviewHandlers.getReview,
    saveReview: reviewHandlers.saveReview,
    reviews: {
      reset: reviewHandlers.reset,
      close: reviewHandlers.close,
    },
  };
}

function registerReconciliationRoutes(routes, deps) {
  const h = createReconciliationHandlers(deps);
  routes.get('/clients', h.listClients);
  routes.post('/clients', h.addClient);
  routes.get('/reconciliation', h.listReconciliation);
  routes.get('/reconciliation/detail', h.getReconciliationDetail);
  routes.get('/communication/draft', h.getCommunicationDraft);
  routes.get('/data-quality', h.getDataQuality);
  routes.get('/reconciliation/review', h.getReview);
  routes.post('/reconciliation/review', h.saveReview);
  return h.reviews;
}

module.exports = { createReconciliationHandlers, registerReconciliationRoutes, registerReviewRoutes };
