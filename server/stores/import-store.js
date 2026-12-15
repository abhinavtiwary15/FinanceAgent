const { randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { getPendingIntakeDays } = require('../config/env');

const STAGE_TTL = 30 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const LEASE = 60 * 1000;
const PERIOD = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const decode = value => value === null || value === undefined ? null : JSON.parse(value);

function openImportStore(directory, tenant, pendingIntakeDays = getPendingIntakeDays(), options = {}) {
  const stageTtlMs = Math.min(Math.max(Number(options.stageTtlMs) || STAGE_TTL, 60_000), STAGE_TTL * 2);
  if (!Number.isSafeInteger(pendingIntakeDays) || pendingIntakeDays < 1 || pendingIntakeDays > 365) {
    throw new Error('DECISIONFORGE_PENDING_INTAKE_DAYS must be an integer from 1 to 365.');
  }
  const { DatabaseSync } = require('node:sqlite');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(directory, 'imports.sqlite'));
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 250;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS imports (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, client TEXT NOT NULL, kind TEXT NOT NULL,
      status TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER,
      schema_id TEXT, staged_json TEXT, records_json TEXT, report_json TEXT,
      committed_at INTEGER, counterpart_id TEXT, result_json TEXT, error TEXT,
      lease_token TEXT, lease_until INTEGER
    );
    CREATE INDEX IF NOT EXISTS import_scope ON imports(tenant, client, kind, committed_at);
    CREATE INDEX IF NOT EXISTS import_counterparts ON imports(tenant, client, counterpart_id, committed_at);
    CREATE INDEX IF NOT EXISTS import_jobs ON imports(tenant, status, lease_until);
    CREATE INDEX IF NOT EXISTS import_retention ON imports(tenant, status, created_at);
    CREATE TABLE IF NOT EXISTS import_source_documents (
      import_id TEXT PRIMARY KEY REFERENCES imports(id) ON DELETE CASCADE,
      sha256 TEXT NOT NULL, extension TEXT NOT NULL, original_bytes BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mappings (
      tenant TEXT NOT NULL, client TEXT NOT NULL, schema_id TEXT NOT NULL, mapping_json TEXT NOT NULL,
      PRIMARY KEY (tenant, client)
    );
    CREATE TABLE IF NOT EXISTS mapping_approvals (
      tenant TEXT NOT NULL, client TEXT NOT NULL, schema_id TEXT NOT NULL, revision INTEGER NOT NULL,
      mapping_json TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL, import_id TEXT NOT NULL,
      PRIMARY KEY (tenant, client, schema_id, revision)
    );
    CREATE TABLE IF NOT EXISTS intake_documents (
      tenant TEXT NOT NULL, client TEXT NOT NULL, period TEXT NOT NULL, kind TEXT NOT NULL,
      document_hash TEXT NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
      PRIMARY KEY (tenant, client, period, kind, document_hash)
    );
    CREATE TABLE IF NOT EXISTS intake_receipts (
      request_id TEXT NOT NULL, kind TEXT NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
      document_hash TEXT NOT NULL,
      PRIMARY KEY (request_id, kind)
    );
    CREATE TABLE IF NOT EXISTS reconciliation_results (
      import_id TEXT NOT NULL REFERENCES imports(id),
      tenant TEXT NOT NULL,
      client_gstin TEXT NOT NULL,
      filing_period TEXT NOT NULL,
      reconciliation_id TEXT NOT NULL,
      mismatch_type TEXT,
      risk_label TEXT,
      itc_at_risk REAL NOT NULL DEFAULT 0,
      flag_type TEXT,
      invoice_number TEXT,
      vendor_gstin TEXT,
      vendor_name TEXT,
      statement_import_id TEXT REFERENCES imports(id),
      purchase_import_id TEXT REFERENCES imports(id),
      row_json TEXT NOT NULL,
      PRIMARY KEY (import_id, reconciliation_id)
    );
    CREATE INDEX IF NOT EXISTS recon_results_page
      ON reconciliation_results(tenant, import_id, risk_label, itc_at_risk, reconciliation_id);
    CREATE INDEX IF NOT EXISTS recon_results_lookup
      ON reconciliation_results(tenant, client_gstin, reconciliation_id);
  `);

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function materializeRun(run, parsed, scoredAt) {
    const statementImportId = run.kind === 'gstr2b' ? run.id : run.counterpart_id ?? null;
    const purchaseImportId = run.kind === 'pr' ? run.id : run.counterpart_id ?? null;
    const insert = db.prepare(`
      INSERT OR REPLACE INTO reconciliation_results (
        import_id, tenant, client_gstin, filing_period, reconciliation_id,
        mismatch_type, risk_label, itc_at_risk, flag_type,
        invoice_number, vendor_gstin, vendor_name,
        statement_import_id, purchase_import_id, row_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of parsed.rows || []) {
      const enriched = {
        ...row,
        scored_at: scoredAt ?? null,
        local_filing_period: run.filing_period,
        statement_import_id: statementImportId,
        purchase_import_id: purchaseImportId,
        data_source: 'imported_locally',
      };
      insert.run(
        run.id, tenant, row.client_gstin ?? run.client, run.filing_period ?? '',
        row.reconciliation_id, row.mismatch_type ?? null, row.risk_label ?? null,
        Number(row.itc_at_risk) || 0, row.flag_type ?? null,
        row.invoice_number ?? null, row.vendor_gstin ?? null, row.vendor_name ?? null,
        statementImportId, purchaseImportId, JSON.stringify(enriched)
      );
    }
  }

  transaction(() => {
    const columns = db.prepare('PRAGMA table_info(imports)').all();
    if (!columns.some(column => column.name === 'filing_period')) {
      db.exec('ALTER TABLE imports ADD COLUMN filing_period TEXT');
      db.exec(`UPDATE imports SET status = 'awaiting_counterpart', counterpart_id = NULL,
        lease_token = NULL, lease_until = NULL WHERE status IN ('queued', 'reconciling')`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS import_period ON imports(tenant, client, filing_period, kind, committed_at)');
    const unmaterialized = db.prepare(`
      SELECT id, client, kind, filing_period, counterpart_id, result_json FROM imports
      WHERE tenant = ? AND status = 'completed' AND result_json IS NOT NULL
        AND json_array_length(result_json, '$.rows') > 0
        AND NOT EXISTS (SELECT 1 FROM reconciliation_results r WHERE r.import_id = imports.id)
    `).all(tenant);
    for (const run of unmaterialized) {
      const parsed = decode(run.result_json);
      if (parsed?.rows?.length) materializeRun(run, parsed, parsed.scored_at ?? null);
    }
  });

  function get(client, id) {
    return db.prepare('SELECT * FROM imports WHERE tenant = ? AND client = ? AND id = ?').get(tenant, client, id);
  }

  function prune(now = Date.now()) {
    return transaction(() => {
      const temporary = db.prepare("DELETE FROM imports WHERE tenant = ? AND status = 'staged' AND expires_at <= ?")
        .run(tenant, now).changes;
      const aged = db.prepare(`UPDATE imports SET status = 'expired', staged_json = NULL
        WHERE tenant = ? AND status = 'staged' AND expires_at IS NULL AND created_at <= ?
        AND id IN (SELECT import_id FROM intake_documents WHERE tenant = ?)`)
        .run(tenant, now - pendingIntakeDays * DAY, tenant).changes;
      if (aged) {
        db.prepare(`DELETE FROM intake_documents WHERE tenant = ?
          AND import_id IN (SELECT id FROM imports WHERE tenant = ? AND status = 'expired')`).run(tenant, tenant);
        db.prepare(`DELETE FROM import_source_documents
          WHERE import_id IN (SELECT id FROM imports WHERE tenant = ? AND status = 'expired')`).run(tenant);
      }
      return temporary + aged;
    });
  }

  function saveSource(id, source) {
    if (!source) return;
    db.prepare('INSERT INTO import_source_documents VALUES (?, ?, ?, ?)')
      .run(id, source.sha256, source.extension, source.body);
  }

  function sourceDocument(client, id) {
    return db.prepare(`SELECT s.sha256, s.extension, s.original_bytes
      FROM imports i JOIN import_source_documents s ON s.import_id = i.id
      WHERE i.tenant = ? AND i.client = ? AND i.id = ? AND i.committed_at IS NOT NULL`).get(tenant, client, id);
  }

  function stage(client, kind, data, schemaId, source) {
    const id = randomUUID();
    const now = Date.now();
    transaction(() => {
      db.prepare(`
        INSERT INTO imports(id, tenant, client, kind, status, created_at, expires_at, schema_id, staged_json)
        VALUES (?, ?, ?, ?, 'staged', ?, ?, ?, ?)
      `).run(id, tenant, client, kind, now, now + stageTtlMs, schemaId, JSON.stringify(data));
      saveSource(id, source);
    });
    return get(client, id);
  }

  function receiveIntake({ id, client, period }, kind, data, schemaId, source) {
    return transaction(() => {
      const hash = data.source_document_hash;
      const receipt = db.prepare('SELECT * FROM intake_receipts WHERE request_id = ? AND kind = ?').get(id, kind);
      if (receipt) return receipt.document_hash === hash ? get(client, receipt.import_id) : null;
      let record = db.prepare(`SELECT import_id FROM intake_documents
        WHERE tenant = ? AND client = ? AND period = ? AND kind = ? AND document_hash = ?`).get(tenant, client, period, kind, hash);
      if (!record) {
        const newId = randomUUID();
        db.prepare(`INSERT INTO imports (id, tenant, client, kind, status, created_at, schema_id, staged_json, filing_period)
          VALUES (?, ?, ?, ?, 'staged', ?, ?, ?, ?)`).run(newId, tenant, client, kind, Date.now(), schemaId, JSON.stringify(data), period);
        saveSource(newId, source);
        db.prepare('INSERT INTO intake_documents VALUES (?, ?, ?, ?, ?, ?)').run(tenant, client, period, kind, hash, newId);
        record = { import_id: newId };
      }
      db.prepare('INSERT INTO intake_receipts VALUES (?, ?, ?, ?)').run(id, kind, record.import_id, hash);
      return get(client, record.import_id);
    });
  }

  function intakeReceipts({ id, client }) {
    return db.prepare(`SELECT r.kind, i.id AS import_id, i.status
      FROM intake_receipts r JOIN imports i ON i.id = r.import_id
      WHERE r.request_id = ? AND i.tenant = ? AND i.client = ? ORDER BY r.kind`).all(id, tenant, client);
  }

  function mapping(client) {
    const row = db.prepare('SELECT * FROM mappings WHERE tenant = ? AND client = ?').get(tenant, client);
    return row ? { schema_id: row.schema_id, mapping: decode(row.mapping_json) } : null;
  }

  function saveMapping(client, schemaId, value) {
    db.prepare(`
      INSERT INTO mappings (tenant, client, schema_id, mapping_json) VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant, client) DO UPDATE SET schema_id = excluded.schema_id, mapping_json = excluded.mapping_json
    `).run(tenant, client, schemaId, JSON.stringify(value));
  }

  function mappingApproval(client, schemaId) {
    const row = db.prepare(`SELECT revision, mapping_json, approved_by, approved_at, import_id
      FROM mapping_approvals WHERE tenant = ? AND client = ? AND schema_id = ? ORDER BY revision DESC LIMIT 1`)
      .get(tenant, client, schemaId);
    if (!row) return null;
    const { mapping_json, ...approval } = row;
    return { ...approval, mapping: decode(mapping_json) };
  }

  function approveMapping(client, schemaId, value, actor, importId, expectedRevision) {
    return transaction(() => {
      const previous = mappingApproval(client, schemaId);
      if ((previous?.revision ?? 0) !== expectedRevision) return null;
      db.prepare('INSERT INTO mapping_approvals VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(tenant, client, schemaId, expectedRevision + 1, JSON.stringify(value), actor, new Date().toISOString(), importId);
      return mappingApproval(client, schemaId);
    });
  }

  function commit(client, id, records, report, quarantined) {
    return transaction(() => {
      const row = get(client, id);
      if (!row || row.status !== 'staged') return row;
      const now = Date.now();
      if (row.expires_at !== null && row.expires_at <= now) return null;
      const period = typeof report.filing_period === 'string' && PERIOD.test(report.filing_period) ? report.filing_period : null;
      const latest = period && db.prepare(`
        SELECT id, status FROM imports WHERE tenant = ? AND client = ? AND kind != ? AND filing_period = ?
        AND committed_at IS NOT NULL
        ORDER BY committed_at DESC, rowid DESC LIMIT 1
      `).get(tenant, client, row.kind, period);
      const other = ['quarantined', 'failed'].includes(latest?.status) ? null : latest;
      const status = quarantined ? 'quarantined' : other ? 'queued' : 'awaiting_counterpart';
      db.prepare(`
        UPDATE imports SET status = ?, committed_at = ?, counterpart_id = ?, filing_period = ?, records_json = ?,
          report_json = ?, staged_json = NULL, expires_at = NULL WHERE tenant = ? AND client = ? AND id = ?
      `).run(status, now, quarantined ? null : other?.id ?? null, period, JSON.stringify(records), JSON.stringify(report), tenant, client, id);
      return get(client, id);
    });
  }

  function reconciliationFor(row) {
    if (row.status !== 'awaiting_counterpart') return row;
    return db.prepare(`
      SELECT * FROM imports WHERE tenant = ? AND client = ? AND counterpart_id = ?
      ORDER BY committed_at DESC, rowid DESC LIMIT 1
    `).get(tenant, row.client, row.id) || row;
  }

  function claim(now = Date.now()) {
    return transaction(() => {
      const row = db.prepare(`
        SELECT * FROM imports WHERE tenant = ? AND
        (status = 'queued' OR (status = 'reconciling' AND lease_until <= ?))
        ORDER BY committed_at, rowid LIMIT 1
      `).get(tenant, now);
      if (!row) return null;
      const lease = randomUUID();
      db.prepare("UPDATE imports SET status = 'reconciling', lease_until = ?, lease_token = ? WHERE id = ? AND tenant = ?")
        .run(now + LEASE, lease, row.id, tenant);
      const counterpart = get(row.client, row.counterpart_id);
      return { id: row.id, lease, client: row.client, filing_period: row.filing_period,
        kind: row.kind, records: row.records_json, counterpart: counterpart?.records_json };
    });
  }

  function finish(id, lease, result, error) {
    return transaction(() => {
      const run = db.prepare(`SELECT id, client, kind, filing_period, counterpart_id FROM imports
        WHERE id = ? AND tenant = ? AND lease_token = ? AND status = 'reconciling'`).get(id, tenant, lease);
      if (!run) return false;
      const scoredAt = new Date().toISOString();
      const updated = db.prepare(`
        UPDATE imports SET status = ?, result_json = ?, error = ?, lease_token = NULL, lease_until = NULL
        WHERE id = ? AND tenant = ? AND lease_token = ? AND status = 'reconciling'
      `).run(error ? 'failed' : 'completed', result === null ? null : JSON.stringify({ ...result, scored_at: scoredAt }),
        error, id, tenant, lease).changes === 1;
      if (updated && !error && result !== null) {
        db.prepare('DELETE FROM reconciliation_results WHERE tenant = ? AND client_gstin = ? AND filing_period = ?')
          .run(tenant, run.client, run.filing_period ?? '');
        materializeRun(run, result, scoredAt);
      }
      return updated;
    });
  }

  const ACTIVE_RUNS_CTE = `
    WITH ranked AS (
      SELECT id, client, kind, status, filing_period, counterpart_id,
        ROW_NUMBER() OVER (PARTITION BY client, filing_period, kind ORDER BY committed_at DESC, rowid DESC) AS version
      FROM imports
      WHERE tenant = ? AND client IN (SELECT value FROM json_each(?))
        AND filing_period IS NOT NULL AND committed_at IS NOT NULL
    ),
    active_runs AS (
      SELECT run.id
      FROM ranked run
      JOIN ranked source ON source.id = run.counterpart_id AND source.client = run.client
        AND source.filing_period = run.filing_period AND source.kind <> run.kind
      WHERE run.version = 1 AND source.version = 1 AND run.status = 'completed'
        AND source.status NOT IN ('quarantined', 'failed')
    )
  `;

  function isBlocked(clients) {
    return Boolean(db.prepare(`SELECT 1 FROM (
      SELECT status, ROW_NUMBER() OVER (
        PARTITION BY client, filing_period, kind ORDER BY committed_at DESC, rowid DESC
      ) AS version FROM imports
      WHERE tenant = ? AND client IN (SELECT value FROM json_each(?))
        AND filing_period IS NOT NULL AND committed_at IS NOT NULL
    ) WHERE version = 1 AND status IN ('quarantined', 'failed') LIMIT 1`).get(tenant, JSON.stringify(clients)));
  }

  function completedRows(clients) {
    return db.prepare(`
      ${ACTIVE_RUNS_CTE}
      SELECT r.row_json FROM reconciliation_results r
      WHERE r.tenant = ? AND r.import_id IN (SELECT id FROM active_runs)
      ORDER BY r.filing_period, r.client_gstin, r.reconciliation_id
    `).all(tenant, JSON.stringify(clients), tenant).map(row => decode(row.row_json));
  }

  function findLocalRow(clients, reconciliationId, { includeQuality = false } = {}) {
    const found = db.prepare(`
      ${ACTIVE_RUNS_CTE}
      SELECT r.row_json FROM reconciliation_results r
      WHERE r.tenant = ? AND r.client_gstin IN (SELECT value FROM json_each(?))
        AND r.reconciliation_id = ? AND r.import_id IN (SELECT id FROM active_runs)
        AND (r.risk_label IS NOT NULL OR (? = 1 AND r.flag_type = 'UNKNOWN_AMOUNT'))
      LIMIT 1
    `).get(tenant, JSON.stringify(clients), tenant, JSON.stringify(clients), reconciliationId, includeQuality ? 1 : 0);
    return found ? decode(found.row_json) : null;
  }

  function reconciliationPage(clients, { client_gstin, risk_label, mismatch_type, search, exclude_clean, type, limit = 25, offset = 0 } = {}) {
    return transaction(() => {
      if (isBlocked(clients)) return { blocked: true, total: 0, data: [] };
      const conditions = ['r.tenant = ?', 'r.import_id IN (SELECT id FROM active_runs)', 'r.risk_label IS NOT NULL'];
      const filterArgs = [tenant];
      if (client_gstin) {
        conditions.push('r.client_gstin = ?');
        filterArgs.push(client_gstin);
      }
      if (risk_label) {
        conditions.push('r.risk_label = ?');
        filterArgs.push(risk_label);
      }
      if (mismatch_type) {
        conditions.push('r.mismatch_type = ?');
        filterArgs.push(mismatch_type);
      }
      if (exclude_clean || type === 'detailed') {
        conditions.push("r.mismatch_type != 'CLEAN_MATCH'");
      }
      if (search) {
        const escaped = '%' + String(search).toLowerCase().replace(/[\\%_]/g, '\\$&') + '%';
        conditions.push("(LOWER(COALESCE(r.invoice_number, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.vendor_gstin, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(r.vendor_name, '')) LIKE ? ESCAPE '\\')");
        filterArgs.push(escaped, escaped, escaped);
      }
      const where = conditions.join(' AND ');
      const scopeArgs = [tenant, JSON.stringify(clients), ...filterArgs];
      const { total } = db.prepare(`
        ${ACTIVE_RUNS_CTE}
        SELECT COUNT(*) AS total FROM reconciliation_results r WHERE ${where}
      `).get(...scopeArgs);
      const rows = db.prepare(`
        ${ACTIVE_RUNS_CTE}
        SELECT r.row_json FROM reconciliation_results r WHERE ${where}
        ORDER BY CASE r.risk_label WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 3 WHEN 'NONE' THEN 4 ELSE 5 END,
          r.itc_at_risk DESC, r.reconciliation_id ASC
        LIMIT ? OFFSET ?
      `).all(...scopeArgs, limit, offset);
      return { blocked: false, total, data: rows.map(row => decode(row.row_json)) };
    });
  }

  function importExceptions(clients, offset) {
    return db.prepare(`
      SELECT id AS import_id, client AS client_gstin, filing_period, kind, status, committed_at, error,
        json_extract(report_json, '$.summary') AS summary,
        COALESCE(json_extract(report_json, '$.quarantine_reason'), json_extract(report_json, '$.issues[0].problem')) AS first_issue
      FROM imports
      WHERE tenant = ? AND client IN (SELECT value FROM json_each(?)) AND status IN ('quarantined', 'failed')
      ORDER BY committed_at DESC, rowid DESC LIMIT 26 OFFSET ?
    `).all(tenant, JSON.stringify(clients), offset)
      .map(row => ({ ...row, summary: decode(row.summary) }));
  }

  function reconciliationSnapshot(clients) {
    return transaction(() => {
      const blocked = isBlocked(clients);
      return { blocked, rows: blocked ? [] : completedRows(clients) };
    });
  }

  function qualityFlags(clients) {
    return db.prepare(`
      WITH ranked AS (
        SELECT committed_at, rowid, report_json,
          ROW_NUMBER() OVER (
            PARTITION BY client, COALESCE(filing_period, id), kind
            ORDER BY committed_at DESC, rowid DESC
          ) AS version
        FROM imports
        WHERE tenant = ? AND client IN (SELECT value FROM json_each(?))
          AND committed_at IS NOT NULL
      )
      SELECT flag.value AS item
      FROM ranked
      JOIN json_each(ranked.report_json, '$.quality_flags') AS flag
      WHERE ranked.version = 1
      ORDER BY ranked.committed_at DESC, ranked.rowid DESC, CAST(flag.key AS INTEGER)
    `).all(tenant, JSON.stringify(clients)).map(row => decode(row.item));
  }

  function qualitySnapshot(clients) {
    return transaction(() => [
      ...qualityFlags(clients),
      ...db.prepare(`
        ${ACTIVE_RUNS_CTE}
        SELECT r.row_json FROM reconciliation_results r
        WHERE r.tenant = ? AND r.import_id IN (SELECT id FROM active_runs) AND r.flag_type IS NOT NULL
        ORDER BY r.filing_period, r.client_gstin, r.reconciliation_id
      `).all(tenant, JSON.stringify(clients), tenant)
        .map(row => { const parsed = decode(row.row_json); return { ...parsed, source: parsed.gstin_source }; }),
    ]);
  }

  function periodInputs(clients, keys, includeResults = false) {
    const details = includeResults ? ', result_json, report_json' : '';
    return db.prepare(`SELECT id, client, filing_period, kind, status, committed_at, counterpart_id, summary, skipped_rows, quarantined_adjustments${details} FROM (
      SELECT id, client, filing_period, kind, status, committed_at, counterpart_id,
      json_extract(result_json, '$.summary') AS summary,
      json_extract(report_json, '$.summary.skipped') AS skipped_rows,
      json_extract(report_json, '$.summary.quarantined_adjustments') AS quarantined_adjustments${details}, ROW_NUMBER() OVER (
        PARTITION BY client, filing_period, kind ORDER BY committed_at DESC, rowid DESC
      ) AS version FROM imports
      WHERE tenant = ? AND client IN (SELECT value FROM json_each(?))
      AND (client || ':' || filing_period) IN (SELECT value FROM json_each(?))
      AND committed_at IS NOT NULL
    ) WHERE version = 1 ORDER BY client, filing_period, kind`).all(tenant, JSON.stringify(clients), JSON.stringify(keys));
  }

  function vendorPeriodHistory(reqTenant, client, period, vendorGstin) {
    if (reqTenant !== tenant || typeof client !== 'string' || typeof vendorGstin !== 'string' || !vendorGstin) {
      return null;
    }
    const row = period ? db.prepare(`
      ${ACTIVE_RUNS_CTE}
      SELECT
        COUNT(*) AS total_invoices,
        SUM(CASE WHEN r.mismatch_type = 'CLEAN_MATCH' THEN 1 ELSE 0 END) AS clean_matches,
        SUM(CASE WHEN r.mismatch_type IS NOT NULL AND r.mismatch_type != 'CLEAN_MATCH' THEN 1 ELSE 0 END) AS mismatches,
        SUM(CASE WHEN r.mismatch_type = 'MISSING_IN_2B' THEN 1 ELSE 0 END) AS missing_in_2b,
        SUM(CASE WHEN r.mismatch_type = 'AMOUNT_MISMATCH' THEN 1 ELSE 0 END) AS amount_mismatches,
        SUM(CASE WHEN r.mismatch_type = 'TIMING_DIFFERENCE' THEN 1 ELSE 0 END) AS timing_differences,
        SUM(CASE WHEN r.mismatch_type = 'DUPLICATE_CLAIM' THEN 1 ELSE 0 END) AS duplicate_claims
      FROM reconciliation_results r
      WHERE r.tenant = ? AND r.client_gstin = ? AND r.vendor_gstin = ?
        AND r.import_id IN (SELECT id FROM active_runs)
        AND (r.filing_period = ? OR json_extract(r.row_json, '$.filing_period') = ?)
    `).get(tenant, JSON.stringify([client]), tenant, client, vendorGstin, period, period) : db.prepare(`
      ${ACTIVE_RUNS_CTE}
      SELECT
        COUNT(*) AS total_invoices,
        SUM(CASE WHEN r.mismatch_type = 'CLEAN_MATCH' THEN 1 ELSE 0 END) AS clean_matches,
        SUM(CASE WHEN r.mismatch_type IS NOT NULL AND r.mismatch_type != 'CLEAN_MATCH' THEN 1 ELSE 0 END) AS mismatches,
        SUM(CASE WHEN r.mismatch_type = 'MISSING_IN_2B' THEN 1 ELSE 0 END) AS missing_in_2b,
        SUM(CASE WHEN r.mismatch_type = 'AMOUNT_MISMATCH' THEN 1 ELSE 0 END) AS amount_mismatches,
        SUM(CASE WHEN r.mismatch_type = 'TIMING_DIFFERENCE' THEN 1 ELSE 0 END) AS timing_differences,
        SUM(CASE WHEN r.mismatch_type = 'DUPLICATE_CLAIM' THEN 1 ELSE 0 END) AS duplicate_claims
      FROM reconciliation_results r
      WHERE r.tenant = ? AND r.client_gstin = ? AND r.vendor_gstin = ?
        AND r.import_id IN (SELECT id FROM active_runs)
    `).get(tenant, JSON.stringify([client]), tenant, client, vendorGstin);
    return {
      total_invoices: Number(row?.total_invoices) || 0,
      clean_matches: Number(row?.clean_matches) || 0,
      mismatches: Number(row?.mismatches) || 0,
      missing_in_2b: Number(row?.missing_in_2b) || 0,
      amount_mismatches: Number(row?.amount_mismatches) || 0,
      timing_differences: Number(row?.timing_differences) || 0,
      duplicate_claims: Number(row?.duplicate_claims) || 0,
    };
  }

  function reset() {
    return transaction(() => {
      db.prepare('DELETE FROM intake_receipts WHERE import_id IN (SELECT id FROM imports WHERE tenant = ?)').run(tenant);
      db.prepare('DELETE FROM intake_documents WHERE tenant = ?').run(tenant);
      db.prepare('DELETE FROM reconciliation_results WHERE tenant = ?').run(tenant);
      db.prepare('DELETE FROM mapping_approvals WHERE tenant = ?').run(tenant);
      db.prepare('DELETE FROM mappings WHERE tenant = ?').run(tenant);
      db.prepare('DELETE FROM imports WHERE tenant = ?').run(tenant);
    });
  }

  return { get, prune, stage, sourceDocument, receiveIntake, intakeReceipts, mapping, saveMapping, commit, reconciliationFor, claim, finish,
    mappingApproval, approveMapping, qualityFlags, completedRows, findLocalRow, reconciliationPage, periodInputs, importExceptions, reconciliationSnapshot,
    qualitySnapshot, vendorPeriodHistory, reset,
    close: () => db.close() };
}

function publicImport(row) {
  const report = decode(row.report_json);
  return {
    import_id: row.id,
    client_gstin: row.client,
    kind: row.kind,
    status: row.status,
    committed_at: row.committed_at,
    counterpart_id: row.counterpart_id,
    filing_period: row.filing_period,
    expires_at: row.expires_at,
    ...(report || {}),
    ...(row.error ? { reconciliation_error: row.error } : {}),
  };
}

module.exports = { openImportStore, publicImport };
