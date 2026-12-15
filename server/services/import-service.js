const { createHash } = require('node:crypto');
const { existsSync } = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { GSTIN } = require('../middleware/read-cache');
const { openImportStore, publicImport } = require('../stores/import-store');
const { ImportError, javascript, python, pruneWorkerFiles } = require('../ingest/import-processing');
const { checkedMapping, validateTable } = require('../ingest/parseFile');
const { OPEN_DEMO_UPLOAD_MAX_BYTES, OPEN_DEMO_STAGE_TTL_MS } = require('../config/open-demo');
const { isDemoMode, isVercel } = require('../config/env');
const { startImportRunner } = require('../workers/import-runner');

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const TYPES = {
  '.csv': ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel', 'application/octet-stream'],
  '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip', 'application/octet-stream'],
  '.xls': ['application/vnd.ms-excel', 'application/x-ole-storage', 'application/octet-stream'],
  '.json': ['application/json', 'text/json', 'text/plain', 'application/octet-stream'],
  '.xml': ['application/xml', 'text/xml', 'text/plain', 'application/octet-stream'],
};
const TALLY_MAPPING = {
  invoice_number: 'Invoice number', vendor_gstin: 'Vendor GSTIN', vendor_name: 'Vendor name', invoice_date: 'Invoice date',
  taxable_value: 'Taxable value', cgst: 'CGST', sgst: 'SGST', igst: 'IGST',
};
const PERIOD = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function createUploader(maxFileBytes) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxFileBytes, files: 1, parts: 2, fields: 0, headerPairs: 30 },
  }).single('file');
  const limitLabel = maxFileBytes === OPEN_DEMO_UPLOAD_MAX_BYTES ? '1 MiB' : '4 MiB';
  return (req, res) => new Promise((resolve, reject) => upload(req, res, error => {
    if (!error) return resolve();
    reject(new ImportError(
      error.code === 'LIMIT_FILE_SIZE' ? `Upload exceeds the ${limitLabel} limit.` : 'Send one file using the file field.',
      error.code === 'LIMIT_FILE_SIZE' ? 413 : 400
    ));
  }));
}

function requestedClient(req) {
  const value = req.query.client_gstin ?? req.body?.client_gstin;
  const client = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!GSTIN.test(client)) throw new ImportError('A valid client_gstin is required.');
  if (!req.auth.clients.includes(client)) throw new ImportError('Access to this client is forbidden.', 403);
  return client;
}

function textMatches(buffer, extension) {
  try {
    if (extension === '.xml') {
      const bom = buffer.subarray(0, 2).toString('hex');
      const encoding = bom === 'fffe' ? 'utf-16le' : bom === 'feff' ? 'utf-16be' : 'utf-8';
      return new TextDecoder(encoding, { fatal: true }).decode(buffer).trimStart().startsWith('<');
    }
    const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer).trimStart();
    if (extension === '.json') return content.startsWith('{');
    return content.length > 0 && !/^(?:<|\{|\[|%PDF-)/.test(content) && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content);
  } catch {
    return false;
  }
}

function inspectedFile(file, kind, tallyAllowed) {
  if (!file || !file.size) throw new ImportError('Select a non-empty file.');
  const extension = path.extname(file.originalname).toLowerCase();
  const allowed = kind === 'pr' ? ['.csv', '.xlsx', '.xls'] : ['.json', '.xlsx', '.xls'];
  if (kind === 'pr' && tallyAllowed) allowed.push('.xml');
  if (!allowed.includes(extension) || !TYPES[extension].includes(file.mimetype)) {
    throw new ImportError(`Unsupported file type. Supported: ${allowed.join(', ')}.`, 415);
  }
  const magic = file.buffer.subarray(0, 8).toString('hex');
  if ((extension === '.xlsx' && !magic.startsWith('504b0304')) ||
      (extension === '.xls' && magic !== 'd0cf11e0a1b11ae1') ||
      (extension === '.xml' && !textMatches(file.buffer, extension)) ||
      (['.csv', '.json'].includes(extension) && (magic.startsWith('504b') || magic === 'd0cf11e0a1b11ae1' ||
        file.buffer.includes(0) || !textMatches(file.buffer, extension)))) {
    throw new ImportError('File contents do not match the selected format.', 415);
  }
  return extension;
}

function recordsWithSource(kind, documentId, client, records) {
  return records.map((row, index) => ({
    ...row,
    [kind === 'pr' ? 'client_gstin' : 'recipient_gstin']: client,
    [kind === 'pr' ? 'invoice_id' : 'gstr2b_id']: row.source_voucher_id || `${documentId}:${row.source_row_number ?? index + 1}`,
  }));
}

function reconciliationSummary(rows) {
  return rows.reduce((summary, row) => {
    if (row.flag_type) summary.data_quality++;
    if (row.is_credit_adjustment) summary.adjustments++;
    if (row.mismatch_type === 'CLEAN_MATCH') summary.clean_matches++;
    else if (row.mismatch_type) summary.mismatches++;
    summary.itc_at_risk_cents += Math.round(row.itc_at_risk * 100);
    return summary;
  }, { total: rows.length, clean_matches: 0, mismatches: 0, adjustments: 0, data_quality: 0, itc_at_risk_cents: 0 });
}

function isLoopback(value) {
  return ['localhost', '::1', '[::1]'].includes(value) || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(value || '');
}

function createImportService({ directory, tenant, trustedIntakeOrigin, trustedOfficeOrigin, evidenceReady, openMode = false }) {
  let store;
  let operations = 0;
  const maxFileBytes = openMode ? OPEN_DEMO_UPLOAD_MAX_BYTES : MAX_FILE_BYTES;
  const stageTtlMs = openMode ? OPEN_DEMO_STAGE_TTL_MS : undefined;
  const multipart = createUploader(maxFileBytes);

  function getStore() {
    if (!store) store = openImportStore(directory, tenant, undefined, stageTtlMs ? { stageTtlMs } : {});
    store.prune();
    return store;
  }

  const runner = startImportRunner({
    directory,
    tenant,
    getStore,
    hasStore: () => Boolean(store),
    evidenceReady,
    python,
    reconciliationSummary,
    pruneWorkerFiles,
  });

  function enabled(req, res, next) {
    if (isVercel() || isDemoMode()) {
      return res.status(403).json({
        error: 'Imports are disabled in this deployment. Use the local app with durable storage.',
        code: 'IMPORTS_DISABLED',
      });
    }
    if (req.auth.tenant !== tenant) {
      return res.status(403).json({
        error: 'Imports are disabled for this tenant on this local instance.',
        code: 'FORBIDDEN',
      });
    }
    if (trustedOfficeOrigin && req.socket.encrypted && req.auth.user_id &&
        (!req.get('Origin') || req.get('Origin') === trustedOfficeOrigin)) return next();
    let originAllowed = true;
    if (req.get('Origin')) {
      try {
        const origin = new URL(req.get('Origin'));
        originAllowed = origin.origin === trustedIntakeOrigin || (['http:', 'https:'].includes(origin.protocol) && isLoopback(origin.hostname));
      } catch {
        originAllowed = false;
      }
    }
    if (!isLoopback(req.socket.remoteAddress) || !originAllowed) {
      return res.status(403).json({
        error: 'Local imports require a loopback connection and a local browser origin.',
        code: 'IMPORTS_LOCAL_ONLY',
      });
    }
    next();
  }

  function handle(action, limitOperations = false) {
    return async (req, res) => {
      if (limitOperations && operations >= 2) return res.status(429).json({ error: 'Import processing is busy. Try again shortly.' });
      if (limitOperations) operations++;
      try {
        await action(req, res);
      } catch (error) {
        if (!(error instanceof ImportError)) console.warn('[imports] Request failed:', error.message);
        res.status(error.status || 503).json({ error: error instanceof ImportError ? error.message : 'Local import storage is unavailable.' });
      } finally {
        if (limitOperations) operations--;
      }
    };
  }

  function load(req, id) {
    const client = requestedClient(req);
    if (typeof id !== 'string' || !ID.test(id)) throw new ImportError('A valid import_id is required.');
    const row = getStore().get(client, id);
    if (!row) throw new ImportError('Import not found or expired.', 404);
    return row;
  }

  function describe(row, req) {
    const response = publicImport(row);
    if (row.status === 'staged') {
      const data = JSON.parse(row.staged_json);
      if (row.kind === 'gstr2b') return {
        ...response, section_summary: data.section_summary, source_document: data.source_document ?? null,
      };
      const approval = getStore().mappingApproval(row.client, row.schema_id);
      const saved = req?.namedFirm ? null : getStore().mapping(row.client);
      return {
        ...response,
        columns: data.headers.filter(Boolean),
        source_document: data.source_document ?? null,
        ...(data.tally_source ? { tally_source: data.tally_source, filing_period: data.tally_source.filing_period } : {}),
        savedMapping: approval?.mapping ?? saved?.mapping ?? null,
        mappingValid: Boolean(approval || saved?.schema_id === row.schema_id),
        mappingApproval: approval && { revision: approval.revision, approved_by: approval.approved_by },
      };
    }
    const job = getStore().reconciliationFor(row);
    const result = job.result_json && JSON.parse(job.result_json);
    return {
      ...response,
      status: job.status,
      ...(job.id !== row.id ? { reconciliation_import_id: job.id } : {}),
      ...(result ? { reconciliation: result.summary } : {}),
      source_document: response.source_document ?? null,
      ...(job.error ? { reconciliation_error: job.error } : {}),
    };
  }

  async function prepareUpload(req, res, kind, client) {
    await multipart(req, res);
    const extension = inspectedFile(req.file, kind, Boolean(req.auth && !openMode && !isDemoMode() && !isVercel()));
    const data = kind === 'gstr2b'
      ? await python('gstr2b', extension, req.file.buffer)
      : extension === '.xml' ? await python('tally', extension, req.file.buffer)
      : extension === '.csv' ? await javascript('csv', req.file.buffer) : await python('workbook', extension, req.file.buffer);
    data.source_document_hash = createHash('sha256').update(req.file.buffer).digest('hex');
    const source = { extension, sha256: data.source_document_hash, body: req.file.buffer };
    if (!openMode) {
      data.source_document = {
        sha256: source.sha256, extension, bytes: source.body.length,
        uploaded_by: req.auth?.user_id ?? null,
      };
    }
    let schemaId = null;
    if (kind === 'pr') {
      if (data.tally_source) {
        if (data.tally_source.company_gstin !== client) {
          throw new ImportError('The Tally company GSTIN must match the selected client.', 422);
        }
      } else validateTable(data.headers, data.rows);
      schemaId = createHash('sha256').update(JSON.stringify(data.tally_source ? ['tally', data.headers] : data.headers)).digest('hex');
    } else {
      const actual = data.section_summary.recipient_gstin;
      const known = [actual, ...[...data.records, ...data.flagged_records].map(row => row.recipient_gstin)];
      if (known.some(recipient => typeof recipient === 'string' && GSTIN.test(recipient) && recipient !== client)) {
        throw new ImportError('GSTR-2B recipient GSTIN must match the selected client.', 422);
      }
      data.unknown_recipient = actual !== client || known.some(recipient => recipient !== client);
    }
    return { data, schemaId, source: data.source_document ? source : null };
  }

  function filingPeriod(kind, parsed, rows, requested) {
    if (requested !== undefined && (typeof requested !== 'string' || !PERIOD.test(requested))) {
      throw new ImportError('filing_period must be YYYY-MM.');
    }
    const periods = new Set(rows.map(row => kind === 'pr' ? row.invoice_date?.slice(0, 7) : row.filing_period));
    if (kind === 'pr' && parsed.tally_source?.filing_period) {
      if (requested && requested !== parsed.tally_source.filing_period) {
        throw new ImportError('The selected filing period must match the Tally voucher booking month.', 422);
      }
      return parsed.tally_source.filing_period;
    }
    if (kind === 'pr' && requested) return requested;
    const declared = kind === 'gstr2b' ? parsed.section_summary.return_period : null;
    const period = declared || (periods.size === 1 ? [...periods][0] : null);
    if (kind === 'gstr2b' && requested && requested !== period) {
      throw new ImportError('The requested period does not match the statement period.', 422);
    }
    return typeof period === 'string' && PERIOD.test(period) ? period : null;
  }

  async function stageUpload(req, res, kind) {
    const client = requestedClient(req);
    const { data, schemaId, source } = await prepareUpload(req, res, kind, client);
    const row = getStore().stage(client, kind, data, schemaId, source);
    return res.status(201).json(describe(row, req));
  }

  function saveMapping(req, res) {
    const row = load(req, req.body?.import_id);
    if (row.kind !== 'pr' || row.status !== 'staged') throw new ImportError('A staged Purchase Register import is required.', 409);
    const { headers, tally_source } = JSON.parse(row.staged_json);
    if (tally_source) throw new ImportError('Tally imports use a fixed field mapping.', 409);
    let mapping;
    try {
      mapping = checkedMapping(headers, req.body.mapping);
    } catch (error) {
      throw new ImportError(error.message);
    }
    if (req.namedFirm) {
      if (req.auth.case_role !== 'ca') throw new ImportError('Only a CA can approve reusable mappings.', 403);
      const expected = req.body.expected_revision;
      if (!Number.isSafeInteger(expected) || expected < 0) throw new ImportError('A mapping revision is required.');
      const approved = getStore().approveMapping(row.client, row.schema_id, mapping, req.auth.user_id, row.id, expected);
      if (!approved) throw new ImportError('Mapping approval changed. Reload the file and review it again.', 409);
      return res.json({ success: true, revision: approved.revision });
    }
    getStore().saveMapping(row.client, row.schema_id, mapping);
    return res.json({ success: true });
  }

  async function ingest(req, res) {
    const row = load(req, req.body?.import_id);
    if (row.status !== 'staged') return res.json(describe(row, req));
    const staged = JSON.parse(row.staged_json);
    const tally = staged.tally_source;
    const parsed = row.kind === 'pr' ? await javascript('normalize', staged, tally ? TALLY_MAPPING : req.body.mapping) : staged;
    if (tally) {
      parsed.tally_source = tally;
      parsed.issues = [...tally.issues, ...parsed.issues];
      parsed.summary.total = tally.total;
      parsed.summary.skipped += tally.skipped;
      parsed.summary.issues_count = parsed.issues.length;
    }
    const allRows = [...parsed.records, ...parsed.flagged_records].sort((a, b) => a.source_row_number - b.source_row_number);
    const period = filingPeriod(row.kind, parsed, allRows, row.filing_period || req.body.filing_period);
    const declaredMismatch = parsed.section_summary?.sections.B2B.status === 'mismatch';
    const invalidItc = row.kind === 'gstr2b' ? parsed.flagged_records.filter(record => record.flag_type === 'INVALID_ITC') : [];
    const quarantinedAdjustments = row.kind === 'gstr2b'
      ? parsed.flagged_records.filter(record => record.flag_type === 'QUARANTINED_ADJUSTMENT') : [];
    const nilStatement = row.kind === 'gstr2b' && !allRows.length &&
      Boolean(parsed.section_summary?.sections?.B2B) && Boolean(period);
    const quarantined = (!allRows.length && !nilStatement) || declaredMismatch || Boolean(staged.unknown_recipient) ||
      (invalidItc.length > 0 && !parsed.records.length);
    const quarantineReason = staged.unknown_recipient ? 'Statement recipient GSTIN is missing or invalid.'
      : declaredMismatch ? 'Declared statement totals differ from the parsed rows.'
        : invalidItc.length && !parsed.records.length ? 'All supported statement rows have invalid ITC.' : 'No supported rows were available.';
    const documentId = staged.source_document_hash || row.id;
    const records = staged.unknown_recipient ? allRows : recordsWithSource(row.kind, documentId, row.client, allRows);
    const flags = staged.unknown_recipient ? (allRows.length ? allRows : [{}]).map(record => ({
      ...record, flag_type: 'UNKNOWN_RECIPIENT',
      flag_detail: 'Statement recipient is missing or invalid. The invoice was quarantined.',
    })) : invalidItc;
    const quality_flags = flags.map((record, index) => ({
      reconciliation_id: createHash('sha256').update(JSON.stringify([row.client, documentId, index])).digest('hex'),
      client_gstin: row.client,
      recipient_gstin: staged.unknown_recipient ? null : row.client,
      vendor_gstin: record.vendor_gstin ?? null,
      invoice_number: record.invoice_number ?? null,
      invoice_date: record.invoice_date ?? null,
      flag_type: record.flag_type,
      validation_error: record.flag_detail,
      source: 'gstr2b',
    }));
    const skipped = parsed.section_summary ? Object.values(parsed.section_summary.unsupported_sections).reduce((sum, count) => sum + count, 0) : 0;
    if (row.filing_period && req.body.filing_period !== undefined && req.body.filing_period !== row.filing_period) {
      throw new ImportError('This client upload belongs to a different filing period.', 422);
    }
    const approval = row.kind === 'pr' ? getStore().mappingApproval(row.client, row.schema_id) : null;
    const applied = approval && Object.entries(approval.mapping).every(([key, value]) => req.body.mapping?.[key] === value) &&
      Object.entries(req.body.mapping || {}).filter(([, value]) => value !== '').length === Object.keys(approval.mapping).length;
    const committed = getStore().commit(row.client, row.id, records, {
      summary: parsed.summary || {
        total: allRows.length + skipped,
        clean: parsed.records.length,
        flagged: parsed.flagged_records.length,
        skipped,
        ...(quarantinedAdjustments.length && { quarantined_adjustments: quarantinedAdjustments.length }),
        issues_count: parsed.issues.length,
      },
      issues: parsed.issues,
      quality_flags,
      ...(staged.source_document ? { source_document: staged.source_document } : {}),
      ...(tally ? { tally_source: tally } : {}),
      ...(quarantined && { quarantine_reason: quarantineReason }),
      ...(applied ? { mapping_approval: { revision: approval.revision, approved_by: approval.approved_by, source_import_id: approval.import_id } } : {}),
      filing_period: period,
      ...(parsed.section_summary ? { section_summary: parsed.section_summary } : {}),
    }, quarantined);
    if (!committed) throw new ImportError('Import not found or expired.', 404);
    setImmediate(runner.runQueued);
    return res.status(202).json(describe(committed, req));
  }

  function getImport(req, res) {
    const row = load(req, req.params.id);
    return res.json(describe(row, req));
  }

  function getSourceDocument(req, res) {
    const row = load(req, req.params.id);
    const source = getStore().sourceDocument(row.client, row.id);
    if (!source) throw new ImportError('The original file is unavailable for this import.', 404);
    const body = Buffer.from(source.original_bytes);
    if (!Object.hasOwn(TYPES, source.extension) || createHash('sha256').update(body).digest('hex') !== source.sha256) {
      throw new ImportError('The retained file did not pass its integrity check.', 409);
    }
    const filename = 'FinAgent-' + (row.kind === 'pr' ? 'register-' : 'gstr2b-') + row.id + source.extension;
    res.attachment(filename).set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(body.length),
      'X-Content-Type-Options': 'nosniff',
      'X-Source-Sha256': source.sha256,
      'Cache-Control': 'no-store',
    }).end(body);
  }

  function getExceptions(req, res) {
    const value = req.query.offset ?? '0';
    if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) throw new ImportError('Invalid offset.');
    const offset = Number(value);
    const rows = getStore().importExceptions(req.auth.clients, offset);
    return res.json({ data: rows.slice(0, 25), next_offset: rows.length > 25 ? offset + 25 : null });
  }

  function getResults(req, res) {
    const row = load(req, req.params.id);
    const job = getStore().reconciliationFor(row);
    if (job.status !== 'completed') throw new ImportError('Reconciliation results are not available.', 409);
    const rawOffset = req.query.offset ?? '0';
    if (typeof rawOffset !== 'string' || !/^\d{1,6}$/.test(rawOffset)) throw new ImportError('Invalid offset.');
    const offset = Number(rawOffset);
    const result = JSON.parse(job.result_json);
    return res.json({ data: result.rows.slice(offset, offset + 100), total: result.rows.length, offset, limit: 100 });
  }

  function localScope(req) {
    if (isVercel() || isDemoMode() || req.auth.tenant !== tenant) return null;
    return req.inputs?.client_gstin ? [req.inputs.client_gstin] : req.auth.clients;
  }

  return {
    enabled,
    handle,
    stageUpload,
    saveMapping,
    ingest,
    getImport,
    getSourceDocument,
    getExceptions,
    getResults,
    async checkLocalPipeline() {
      getStore();
      const result = await python('reconcile', '.json', JSON.stringify({ pr: [], gstr2b: [] }));
      if (!Array.isArray(result) || result.length) throw new Error('Local import worker probe returned an unexpected result.');
    },
    receiveIntake: authorize => handle(async (req, res) => {
      const kind = req.params.kind;
      const request = authorize(req, res, kind);
      if (!request) return;
      const { data, schemaId, source } = await prepareUpload(req, res, kind, request.client);
      if (kind === 'gstr2b') {
        if (data.unknown_recipient) throw new ImportError('The statement needs a verified recipient GSTIN.', 422);
        filingPeriod(kind, data, [...data.records, ...data.flagged_records], request.period);
      }
      if (!authorize(req, res, kind)) return;
      const row = getStore().receiveIntake(request, kind, data, schemaId, source);
      if (!row) return res.status(409).json({ error: 'A different file was already received. Ask the firm for a replacement link.' });
      return res.status(202).json({ kind, status: row.status, import_id: row.id });
    }, true),
    intakeReceipts(request) {
      return store || existsSync(path.join(directory, 'imports.sqlite')) ? getStore().intakeReceipts(request) : [];
    },
    completedRows(req) {
      const clients = localScope(req);
      if (!clients) return null;
      if (!store && !existsSync(path.join(directory, 'imports.sqlite'))) return [];
      return getStore().completedRows(clients);
    },
    findLocalRow(req, reconciliationId, options) {
      const clients = localScope(req);
      if (!clients) return null;
      if (!store && !existsSync(path.join(directory, 'imports.sqlite'))) return null;
      return getStore().findLocalRow(clients, reconciliationId, options);
    },
    reconciliationPage(req, query) {
      const clients = localScope(req);
      if (!clients) return null;
      return store || existsSync(path.join(directory, 'imports.sqlite'))
        ? getStore().reconciliationPage(clients, query)
        : { blocked: false, total: 0, data: [] };
    },
    reconciliationSnapshot(req) {
      const clients = localScope(req);
      if (!clients) return null;
      return store || existsSync(path.join(directory, 'imports.sqlite'))
        ? getStore().reconciliationSnapshot(clients)
        : { blocked: false, rows: [] };
    },
    qualitySnapshot(req) {
      const clients = localScope(req);
      if (!clients) return null;
      if (!store && !existsSync(path.join(directory, 'imports.sqlite'))) return [];
      return getStore().qualitySnapshot(clients);
    },
    qualityFlags(req) {
      const clients = localScope(req);
      if (!clients || (!store && !existsSync(path.join(directory, 'imports.sqlite')))) return [];
      return getStore().qualityFlags(clients);
    },
    periodInputs(req, keys, includeResults) {
      const clients = localScope(req);
      if (!clients) return null;
      return store || existsSync(path.join(directory, 'imports.sqlite')) ? getStore().periodInputs(clients, keys, includeResults) : [];
    },
    vendorHistory(req, client, period, vendorGstin) {
      if (!req?.auth?.tenant || req.auth.tenant !== tenant || !req.auth.clients?.includes(client)) return null;
      if (!store && !existsSync(path.join(directory, 'imports.sqlite'))) {
        return {
          total_invoices: 0, clean_matches: 0, mismatches: 0,
          missing_in_2b: 0, amount_mismatches: 0, timing_differences: 0, duplicate_claims: 0,
        };
      }
      return getStore().vendorPeriodHistory(req.auth.tenant, client, period, vendorGstin);
    },
    reset() {
      if (store || existsSync(path.join(directory, 'imports.sqlite'))) {
        getStore().reset();
      }
    },
    close() {
      runner.stop();
      if (store) {
        store.close();
        store = null;
      }
    },
  };
}

module.exports = { createImportService, recordsWithSource, reconciliationSummary };
