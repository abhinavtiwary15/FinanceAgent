const crypto = require('node:crypto');

const PAGE_LIMIT = 100;
const MAX_OFFSET = 100_000;
const RISK_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'NONE'];
const MISMATCH_TYPES = ['CLEAN_MATCH', 'TIMING_DIFFERENCE', 'MISSING_IN_2B', 'MISSING_IN_REGISTER', 'AMOUNT_MISMATCH', 'DUPLICATE_CLAIM'];
const GSTIN = /^(0[1-9]|[12][0-9]|3[0-7])[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const ID = /^[a-f0-9]{64}$/;
const MAX_CACHE = 256;

function clientGstin(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !GSTIN.test(value.trim().toUpperCase())) throw new Error('Invalid client_gstin.');
  return value.trim().toUpperCase();
}

function integer(value, fallback, minimum, name) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value)) || Number(value) < minimum) {
    throw new Error(`${name} must be an integer of at least ${minimum}.`);
  }
  return Number(value);
}

function choice(value, values, name, fallback) {
  if (value === undefined) return fallback;
  if (!values.includes(value)) throw new Error(`Invalid ${name}.`);
  return value;
}

function pageQuery(query) {
  const offset = integer(query.offset, 0, 0, 'offset');
  if (offset > MAX_OFFSET) throw new Error(`offset must be at most ${MAX_OFFSET}.`);
  if (query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 120)) {
    throw new Error('search must be a string of at most 120 characters.');
  }
  return {
    client_gstin: clientGstin(query.client_gstin),
    risk_label: choice(query.risk_label, RISK_ORDER, 'risk_label'),
    mismatch_type: choice(query.mismatch_type, MISMATCH_TYPES, 'mismatch_type'),
    limit: Math.min(integer(query.limit, 25, 1, 'limit'), PAGE_LIMIT),
    offset,
    source: choice(query.source, ['bigquery', 'local'], 'source', 'bigquery'),
    search: query.search?.trim().toLowerCase() || undefined,
    exclude_clean: choice(query.exclude_clean, ['true', 'false'], 'exclude_clean') === 'true',
  };
}

function invoiceQuery(query) {
  if (typeof query.reconciliation_id !== 'string' || !ID.test(query.reconciliation_id)) {
    throw new Error('A valid reconciliation_id is required.');
  }
  return { reconciliation_id: query.reconciliation_id };
}

const sourceChoice = value => choice(value, ['bigquery', 'local'], 'source', 'bigquery');
const sourceOnlyQuery = query => ({ source: sourceChoice(query.source) });
const scopedQuery = query => ({ client_gstin: clientGstin(query.client_gstin), source: sourceChoice(query.source) });

const readQueries = {
  '/clients': sourceOnlyQuery,
  '/reconciliation': pageQuery,
  '/reconciliation/detail': invoiceQuery,
  '/communication/draft': query => ({
    ...invoiceQuery(query),
    draft_type: choice(query.draft_type, ['vendor', 'client'], 'draft_type', 'vendor'),
    lang: choice(query.lang, ['en', 'hi'], 'lang', 'en'),
  }),
  '/data-quality': scopedQuery,
  '/benchmark': () => ({}),
  '/exports': query => ({
    ...pageQuery({ ...query, limit: undefined, offset: undefined }),
    type: choice(query.type, ['ledger', 'detailed', 'summary', 'quality', 'compliance'], 'type'),
  }),
  '/analytics/risk-by-client': sourceOnlyQuery,
  '/analytics/trend': scopedQuery,
  '/vendor-summary': scopedQuery,
};

function createReadCache(demoMode, { localOnly = false } = {}) {
  const entries = new Map();
  function prune() {
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key);
    }
  }
  return {
    clear: () => entries.clear(),
    stats: () => {
      prune();
      return { size: entries.size, max_entries: MAX_CACHE };
    },
    middleware(req, res, next) {
      const route = req.path.toLowerCase().replace(/\/$/, '');
      if (!['GET', 'HEAD'].includes(req.method) || !Object.hasOwn(readQueries, route)) return next();
      try {
        req.inputs = readQueries[route](req.query);
      } catch (error) {
        return res.status(400).json({ error: error.message, code: 'INVALID_QUERY' });
      }

      if (req.inputs.client_gstin && !req.auth?.clients.includes(req.inputs.client_gstin)) {
        return res.status(403).json({ error: 'Access to this client is forbidden.', code: 'FORBIDDEN' });
      }

      if (localOnly && req.inputs.source) {
        if (req.query.source === 'bigquery') return res.status(503).json({
          error: 'BigQuery is disabled in the private office.',
          code: 'DATA_SOURCE_UNAVAILABLE',
        });
        req.inputs.source = 'local';
      }

      if (req.method === 'HEAD') return next();

      // These endpoints must verify the current row before checking rendered text.
      if (route === '/reconciliation/detail' || route === '/communication/draft' || route === '/data-quality' || route === '/exports' || req.inputs.source === 'local') {
        res.set('Cache-Control', 'no-store');
        return next();
      }

      // Only validated inputs influence the cache. Use a digest so exposed
      // diagnostics and retained keys do not contain identifiers or search text.
      const key = crypto.createHash('sha256').update(JSON.stringify([demoMode(), req.auth?.tenant, req.auth?.clients, route, req.inputs])).digest('hex');
      prune();
      if (entries.has(key)) return res.json(entries.get(key).body);
      const json = res.json.bind(res);
      res.json = body => {
        if (res.statusCode === 200) {
          const ttl = route === '/benchmark' ? 300_000 : 120_000;
          entries.set(key, { body, expiresAt: Date.now() + ttl });
          if (entries.size > MAX_CACHE) entries.delete(entries.keys().next().value);
        }
        return json(body);
      };
      next();
    },
  };
}

function demoIdentity(rows) {
  const occurrences = new Map();
  return rows.map(row => {
    const parts = [row.client_gstin, row.vendor_gstin, row.invoice_number].map(value => String(value ?? '').trim().toUpperCase());
    const key = JSON.stringify(parts);
    const occurrence_index = 1 + (occurrences.get(key) || 0);
    occurrences.set(key, occurrence_index);
    const reconciliation_id = crypto.createHash('sha256')
      .update(JSON.stringify(['source-v2', ...parts, 'PR', 'id:' + row.invoice_id, row.pr_invoice_date?.slice(0, 7) || ''])).digest('hex');
    return { ...row, occurrence_index, reconciliation_id };
  });
}

module.exports = { createReadCache, demoIdentity, GSTIN, RISK_ORDER };
