const { createHash, randomUUID } = require('node:crypto');
const { reconciliation_risk_ranked } = require('../config/view-contract.json');
const { isDemoMode, isVercel } = require('../config/env');
const { openCaseStore } = require('../stores/case-store');
const { installOutreach, parseApproval, readOutreach, cancelPending, saveApproval } = require('./case-outreach');
const { runCaseAgent, outreachObservation } = require('./case-agent');
const { installFirmClose, createFirmCloseService, summarizeInputs } = require('./firm-close');
const { installClosePacks, createClosePackService, currentInputPair, matchesCurrentInputs } = require('./close-pack');
const { installClientIntake, createIntakeService } = require('./client-intake');
const { installFirmMemory, readMemory, recordFirmMemory } = require('./firm-memory');
const { installCaseEvents, recordCaseEvent, recentCaseEvents } = require('./case-events');
const { createCaseBackgroundWorker } = require('../workers/outreach-worker');

const reconciliationId = /^[a-f0-9]{64}$/;
const caseId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[0-9a-f]{12}$/;
const verified = record => record.mismatch_type === 'CLEAN_MATCH' && Boolean(record.invoice_id && record.gstr2b_id);
const filingPeriod = record => record.local_filing_period || record.filing_period || record.pr_invoice_date?.slice(0, 7) || null;
const optionalEvidence = ['flag_type', 'duplicate_anchor', 'case_resolution', 'canonical_reconciliation_id'];
const fields = [...reconciliation_risk_ranked, 'local_filing_period', 'statement_import_id', 'purchase_import_id', 'data_source',
  ...optionalEvidence];
const snapshot = record => JSON.stringify(fields.filter(field =>
  field !== 'scored_at' && (!optionalEvidence.includes(field) || record[field] != null)).map(field => record[field] ?? null));
const outreachTypes = new Set(['MISSING_IN_2B', 'AMOUNT_MISMATCH', 'TIMING_DIFFERENCE']);
const manualEvents = { contact: 'manual_supplier_contact', reply: 'manual_supplier_reply' };
const EVIDENCE_POLL_MS = 300_000;

function createCaseService({ findInvoice, localRows, hasStatement, periodInputs, vendorHistory, dataDir, demoMode = isDemoMode, mailbox, intake,
  chooseCaseTool, fixturePlanner, ai, manualCorrespondenceEnabled = false, now = Date.now }) {
  const caseStore = openCaseStore({
    dataDir,
    installers: [installOutreach, installFirmClose, installFirmMemory, installCaseEvents],
  });
  const { store, transaction, hasDatabase } = caseStore;
  const investigations = new Set();
  const clientScope = 'tenant = ? AND client_gstin IN (SELECT value FROM json_each(?))';

  function readManualCorrespondence(connection, id) {
    return Object.fromEntries(connection.prepare(`SELECT kind, actor_user_id, recorded_at,
      json_extract(details, '$.reference') AS reference FROM case_events WHERE case_id = ?
      AND kind IN ('manual_supplier_contact', 'manual_supplier_reply') ORDER BY sequence`).all(id)
      .map(({ kind, ...entry }) => [kind === manualEvents.contact ? 'contact' : 'reply', entry]));
  }
  const scope = req => [req.auth.tenant, JSON.stringify(req.auth.clients)];

  const missingResponse = { status: 404, body: { error: 'Case or reconciliation record not found.', code: 'CASE_NOT_FOUND' } };
  const staleResponse = { status: 409, body: { error: 'Case evidence changed. Reload the case.', code: 'CASE_EVIDENCE_CHANGED' } };
  const localPendingResponse = {
    status: 409,
    body: {
      error: 'Current local evidence is unavailable for this invoice. Check the latest imports before continuing.',
      code: 'CASE_LOCAL_EVIDENCE_UNAVAILABLE',
    },
  };

  function readCase(connection, req, id) {
    return connection.prepare(`SELECT id, client_gstin, reconciliation_id, filing_period, owner_user_id, created_at,
      (SELECT id FROM close_periods WHERE tenant = cases.tenant AND client_gstin = cases.client_gstin
        AND filing_period = cases.filing_period) AS close_period_id
      FROM cases WHERE id = ? AND ${clientScope}`).get(id, ...scope(req));
  }

  let firmClose;

  function withEvidence(connection, req, row) {
    const evidence = connection.prepare(`SELECT version, event, actor_user_id, captured_at, record
      FROM case_evidence WHERE case_id = ? ORDER BY version`).all(row.id)
      .map(entry => ({ ...entry, record: JSON.parse(entry.record) }));
    const signoffs = connection.prepare(`SELECT evidence_version, actor_user_id, signed_at
      FROM case_signoffs WHERE case_id = ? ORDER BY evidence_version`).all(row.id);
    const latest = evidence.at(-1);
    let status = 'open';
    if (verified(latest.record)) status = signoffs.at(-1)?.evidence_version === latest.version ? 'closed' : 'awaiting_ca_signoff';
    const duplicateEvidenceStale = latest.record.case_resolution === 'duplicate_removed' &&
      !matchesCurrentInputs(latest.record, currentInputPair(periodInputs(req, [row.client_gstin + ':' + row.filing_period])));
    if (duplicateEvidenceStale) status = 'open';
    const run = latestRun(connection, row.id);
    return {
      ...row,
      status,
      evidence_version: latest.version,
      evidence,
      signoffs,
      handoffs: firmClose.caseHandoffs(connection, row.id),
      timeline: recentCaseEvents(connection, row.id),
      duplicate_evidence_stale: duplicateEvidenceStale,
      investigation: run && { ...JSON.parse(run.result), id: run.id, evidence_version: run.evidence_version },
      ...(mailbox && { outreach: readOutreach(connection, row.id) }),
    };
  }

  function findCase(req, id) {
    const connection = store();
    const match = connection.prepare(`SELECT id FROM cases WHERE reconciliation_id = ? AND ${clientScope}`)
      .get(id, ...scope(req)) ?? connection.prepare(`SELECT DISTINCT c.id FROM case_evidence e JOIN cases c ON e.case_id = c.id
        WHERE json_extract(e.record, '$.reconciliation_id') = ? AND c.tenant = ?
        AND c.client_gstin IN (SELECT value FROM json_each(?)) LIMIT 1`).get(id, ...scope(req));
    return match ? readCase(connection, req, match.id) : null;
  }

  function appendEvidence(connection, req, id, version, invoice) {
    const record = JSON.stringify(Object.fromEntries(fields.map(field => [field, invoice[field] ?? null])));
    // A fresh scoring timestamp alone does not change the underlying evidence.
    const fingerprint = createHash('sha256').update(snapshot(invoice)).digest('hex');
    const previous = connection.prepare(`SELECT fingerprint, json_extract(record, '$.reconciliation_id') AS reconciliation_id
      FROM case_evidence WHERE case_id = ? AND version = ?`)
      .get(id, version - 1);
    if (previous?.fingerprint === fingerprint) return;
    const replaced = previous?.reconciliation_id && previous.reconciliation_id !== invoice.reconciliation_id;
    if (replaced) {
      const existing = findCase(req, invoice.reconciliation_id);
      if (existing && existing.id !== id) return false;
      connection.prepare('UPDATE cases SET reconciliation_id = ? WHERE id = ?').run(invoice.reconciliation_id, id);
    }
    connection.prepare(`INSERT INTO case_evidence
      (case_id, version, fingerprint, event, actor_user_id, captured_at, record) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, version, fingerprint, replaced ? 'replacement_evidence_linked' : version === 1 ? 'case_opened' :
        invoice.case_resolution === 'duplicate_removed' ? 'duplicate_removal_verified' : 'evidence_refreshed',
        req.auth.user_id, new Date().toISOString(), record);
    if (version > 1) cancelPending(connection, id, now(), 'evidence_changed');
  }

  function currentVersion(connection, id) {
    return connection.prepare('SELECT MAX(version) AS version FROM case_evidence WHERE case_id = ?').get(id).version;
  }

  function recordedEvidence(connection, id, version) {
    return JSON.parse(connection.prepare('SELECT record FROM case_evidence WHERE case_id = ? AND version = ?').get(id, version).record);
  }

  function localInvoiceGroup(req, client, period, invoice) {
    if (!invoice.invoice_number || !invoice.vendor_gstin) return [];
    return (localRows(req) ?? []).filter(candidate => candidate.client_gstin === client &&
      candidate.local_filing_period === period && candidate.vendor_gstin === invoice.vendor_gstin &&
      candidate.invoice_number === invoice.invoice_number);
  }

  function identifyDuplicate(req, invoice, anchor) {
    if (invoice.mismatch_type !== 'DUPLICATE_CLAIM' || invoice.data_source !== 'imported_locally') return invoice;
    if (!anchor) {
      const group = localInvoiceGroup(req, invoice.client_gstin, filingPeriod(invoice), invoice);
      const statementRows = group.filter(candidate => candidate.gstr2b_id);
      const original = statementRows[0];
      if (statementRows.length !== 1 || !original.invoice_id || original.occurrence_index !== 1 ||
          !original.statement_import_id || !invoice.purchase_import_id) return invoice;
      anchor = { source_register: invoice.purchase_import_id, statement_receipt: original.statement_import_id,
        statement_row: original.gstr2b_id };
    }
    return { ...invoice, duplicate_anchor: anchor };
  }

  function correctedDuplicate(req, row, previous) {
    const anchor = previous.duplicate_anchor;
    if (!anchor) return null;
    const group = localInvoiceGroup(req, row.client_gstin, row.filing_period, previous);
    const candidate = group[0];
    if (group.length !== 1 || !verified(candidate) || candidate.occurrence_index !== 1 ||
        candidate.purchase_import_id === anchor.source_register || candidate.gstr2b_id !== anchor.statement_row ||
        (candidate.statement_import_id !== anchor.statement_receipt && previous.case_resolution !== 'duplicate_removed')) return null;
    return { ...candidate, reconciliation_id: row.reconciliation_id, case_resolution: 'duplicate_removed', duplicate_anchor: anchor,
      canonical_reconciliation_id: candidate.reconciliation_id };
  }

  function replacementInvoice(req, row, previous) {
    if (previous.data_source !== 'imported_locally' || previous.flag_type !== 'UNKNOWN_AMOUNT' ||
        !previous.invoice_id || !previous.gstr2b_id || !previous.invoice_number || !previous.vendor_gstin) return null;
    const prMissing = previous.pr_taxable_value == null || previous.pr_total_itc_claimed == null;
    const statementMissing = previous.b_taxable_value == null || previous.b_itc_available == null;
    if (prMissing === statementMissing) return null;
    const candidates = localInvoiceGroup(req, row.client_gstin, row.filing_period, previous);
    if (candidates.length !== 1 || !verified(candidates[0])) return null;
    const candidate = candidates[0];
    const correctRegister = candidate.gstr2b_id === previous.gstr2b_id &&
      candidate.statement_import_id === previous.statement_import_id && candidate.purchase_import_id !== previous.purchase_import_id;
    const correctStatement = candidate.invoice_id === previous.invoice_id &&
      candidate.purchase_import_id === previous.purchase_import_id && candidate.statement_import_id !== previous.statement_import_id;
    return (prMissing ? correctRegister : correctStatement) ? candidate : null;
  }

  async function caseInvoice(req, row, previous) {
    const current = await findInvoice(req, previous.reconciliation_id || row.reconciliation_id, {
      localOnly: previous.data_source === 'imported_locally', includeQuality: true,
    });
    if (current) return identifyDuplicate(req, current, previous.duplicate_anchor);
    return correctedDuplicate(req, row, previous) || replacementInvoice(req, row, previous);
  }

  function latestRun(connection, id) {
    return connection.prepare(`SELECT * FROM case_agent_runs WHERE case_id = ?
      ORDER BY started_at DESC, rowid DESC LIMIT 1`).get(id) || null;
  }

  function findReplacementCase(connection, req, invoice) {
    if (invoice.data_source !== 'imported_locally' || !verified(invoice)) return null;
    const rows = connection.prepare(`SELECT c.id, c.client_gstin, c.filing_period, e.record
      FROM cases c JOIN case_evidence e ON e.case_id = c.id
      AND e.version = (SELECT MAX(version) FROM case_evidence WHERE case_id = c.id)
      WHERE c.tenant = ? AND c.client_gstin = ? AND c.filing_period = ?
      AND json_extract(e.record, '$.flag_type') = 'UNKNOWN_AMOUNT'
      AND json_extract(e.record, '$.vendor_gstin') = ? AND json_extract(e.record, '$.invoice_number') = ?`)
      .all(req.auth.tenant, invoice.client_gstin, filingPeriod(invoice), invoice.vendor_gstin, invoice.invoice_number);
    const matches = rows.filter(row =>
      replacementInvoice(req, row, JSON.parse(row.record))?.reconciliation_id === invoice.reconciliation_id);
    return matches.length === 1 ? readCase(connection, req, matches[0].id) : null;
  }

  function responseBody(req, row) {
    const connection = store();
    const result = withEvidence(connection, req, row);
    return {
      ...result,
      can_sign_off: req.auth.case_role === 'ca',
      ...(manualCorrespondenceEnabled && {
        manual_correspondence: readManualCorrespondence(connection, row.id),
        can_record_correspondence: req.auth.case_role === 'ca' || row.owner_user_id === req.auth.user_id,
      }),
      memory: readMemory(connection, req.auth.tenant, row.client_gstin, result.evidence.at(-1).record),
    };
  }

  function recordManualCorrespondence(req, id) {
    if (!manualCorrespondenceEnabled) return { status: 403, body: { error: 'Manual correspondence is available in the private office.' } };
    return transaction(connection => {
      const row = readCase(connection, req, id);
      if (!row) return missingResponse;
      if (req.auth.case_role !== 'ca' && row.owner_user_id !== req.auth.user_id) {
        return { status: 403, body: { error: 'Only the case owner or a CA can record correspondence.' } };
      }
      const { kind, expected_version, reference } = req.body;
      const documentReference = reference.trim();
      if (!documentReference) return { status: 400, body: { error: 'Enter a reference from the firm mailbox.' } };
      if (currentVersion(connection, id) !== expected_version) return staleResponse;
      const history = readManualCorrespondence(connection, id);
      if (history[kind]) return { status: 200, body: responseBody(req, row) };
      if ((kind === 'contact' && !outreachTypes.has(recordedEvidence(connection, id, expected_version).mismatch_type)) ||
          (kind === 'reply' && !history.contact)) {
        return { status: 409, body: { error: 'Record contact on a supplier exception before recording a reply.' } };
      }
      recordCaseEvent(connection, id, manualEvents[kind], req.auth.user_id, { evidence_version: expected_version, reference: documentReference });
      return { status: 201, body: responseBody(req, row) };
    });
  }

  function handler(run) {
    return async (req, res) => {
      if (!req.auth.user_id) {
        return res.status(403).json({ error: 'Case access requires a named user.', code: 'CASE_USER_REQUIRED' });
      }
      if (demoMode() || isVercel()) {
        return res.status(503).json({ error: 'Durable case storage is unavailable in this deployment.', code: 'CASE_STORAGE_UNAVAILABLE' });
      }
      if (req.params.id && !caseId.test(req.params.id)) return res.status(404).json(missingResponse.body);
      try {
        await run(req, res);
      } catch {
        return res.status(503).json({ error: 'Could not access the case or its evidence.', code: 'CASE_UNAVAILABLE' });
      }
    };
  }

  firmClose = createFirmCloseService({ transaction, readCase, periodInputs, responseBody, now });
  const closePack = createClosePackService({
    transaction,
    openPeriod: firmClose.openPeriod,
    periodInputs,
    summarizeInputs,
    now,
  });
  const clientIntake = createIntakeService({
    store,
    transaction,
    openPeriod: firmClose.openPeriod,
    ...intake,
    now,
  });

  async function openOrFindCase(req) {
    const id = req.body?.reconciliation_id;
    if (typeof id !== 'string' || !reconciliationId.test(id)) {
      return { status: 400, body: { error: 'A valid reconciliation_id is required.', code: 'INVALID_RECONCILIATION_ID' } };
    }
    const existing = findCase(req, id);
    if (existing) return { status: 200, body: responseBody(req, existing) };
    const invoice = await findInvoice(req, id, { includeQuality: true });
    if (!invoice || !req.auth.clients.includes(invoice.client_gstin)) return missingResponse;
    const result = transaction(connection => {
      const { created, row } = openCaseForInvoice(connection, req, id, invoice);
      return { created, body: responseBody(req, row) };
    });
    return { status: result.created ? 201 : 200, body: result.body };
  }

  function openCaseForInvoice(connection, req, id, invoice) {
    const linked = findCase(req, id) || findReplacementCase(connection, req, invoice);
    if (linked) return { created: false, row: linked };
    const proposed = randomUUID();
    const key = [req.auth.tenant, invoice.client_gstin, id];
    const period = filingPeriod(invoice);
    const createdAt = new Date().toISOString();
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(period ?? '')) {
      const periodId = randomUUID();
      const createdPeriod = connection.prepare(`INSERT INTO close_periods (id, tenant, client_gstin, filing_period, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (tenant, client_gstin, filing_period) DO NOTHING`)
        .run(periodId, req.auth.tenant, invoice.client_gstin, period, createdAt);
      if (createdPeriod.changes === 1 && req.auth.case_role === 'ca') {
        connection.prepare(`INSERT INTO close_assignments (period_id, owner_user_id, reviewer_user_id, due_date, revision)
          VALUES (?, ?, ?, '', 1) ON CONFLICT(period_id) DO NOTHING`)
          .run(periodId, req.auth.user_id, req.auth.user_id);
      }
    }
    const insert = connection.prepare(`INSERT INTO cases
      (id, tenant, client_gstin, reconciliation_id, filing_period, owner_user_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant, client_gstin, reconciliation_id) DO NOTHING`)
      .run(proposed, ...key, period, req.auth.user_id, createdAt);
    const created = insert.changes === 1;
    if (created) appendEvidence(connection, req, proposed, 1, identifyDuplicate(req, invoice));
    const row = connection.prepare('SELECT id FROM cases WHERE tenant = ? AND client_gstin = ? AND reconciliation_id = ?').get(...key);
    return { created, row: readCase(connection, req, row.id) };
  }

  async function openCaseBatch(req) {
    const candidates = [];
    for (const id of req.body.reconciliation_ids) {
      const invoice = await findInvoice(req, id, { includeQuality: true, localOnly: true });
      candidates.push({ id, invoice: invoice && req.auth.clients.includes(invoice.client_gstin) ? invoice : null });
    }
    const results = transaction(connection => candidates.map(({ id, invoice }) => {
      if (!invoice) return { reconciliation_id: id, outcome: 'unavailable' };
      if (!invoice.flag_type && (invoice.mismatch_type === 'CLEAN_MATCH' || !invoice.mismatch_type || invoice.is_credit_adjustment)) {
        return { reconciliation_id: id, outcome: 'not_actionable' };
      }
      const { created, row } = openCaseForInvoice(connection, req, id, invoice);
      return { reconciliation_id: id, outcome: created ? 'opened' : 'existing', case_id: row.id };
    }));
    return { status: 200, body: { results } };
  }

  function getCaseByReconciliation(req) {
    const id = req.query.reconciliation_id;
    if (typeof id !== 'string' || !reconciliationId.test(id)) {
      return { status: 400, body: { error: 'A valid reconciliation_id is required.', code: 'INVALID_RECONCILIATION_ID' } };
    }
    const row = findCase(req, id);
    return row ? { status: 200, body: responseBody(req, row) } : missingResponse;
  }

  function getCaseById(req, id) {
    const row = readCase(store(), req, id);
    return row ? { status: 200, body: responseBody(req, row) } : missingResponse;
  }

  async function updateEvidence(req, id, sign = false) {
    const expected = req.body?.expected_version;
    if (!Number.isSafeInteger(expected) || expected < 1) {
      return { status: 400, body: { error: 'A valid expected_version is required.', code: 'INVALID_EVIDENCE_VERSION' } };
    }
    const row = readCase(store(), req, id);
    if (!row) return missingResponse;
    if (sign && req.auth.case_role !== 'ca') {
      return { status: 403, body: { error: 'Case sign-off requires a CA.', code: 'CASE_SIGNOFF_FORBIDDEN' } };
    }
    if (currentVersion(store(), row.id) !== expected) return staleResponse;
    const previous = recordedEvidence(store(), row.id, expected);
    const invoice = await caseInvoice(req, row, previous);
    if (!invoice && previous.data_source === 'imported_locally') return localPendingResponse;
    if (!invoice || invoice.client_gstin !== row.client_gstin || filingPeriod(invoice) !== row.filing_period) return missingResponse;
    const result = transaction(connection => {
      if (currentVersion(connection, row.id) !== expected) return null;
      if (appendEvidence(connection, req, row.id, expected + 1, invoice) === false) return null;
      if (sign) {
        if (currentVersion(connection, row.id) !== expected) return null;
        if (!verified(invoice)) return { unverified: true };
        connection.prepare(`INSERT INTO case_signoffs (case_id, evidence_version, actor_user_id, signed_at)
          VALUES (?, ?, ?, ?) ON CONFLICT (case_id, evidence_version) DO NOTHING`)
          .run(row.id, expected, req.auth.user_id, new Date().toISOString());
        connection.prepare('UPDATE case_outreach SET next_poll_at = NULL WHERE case_id = ?').run(row.id);
      }
      return responseBody(req, readCase(connection, req, row.id));
    });
    if (result?.unverified) {
      return {
        status: 422,
        body: { error: 'The invoice needs a verified clean match before it can be signed off.', code: 'CASE_NOT_VERIFIED' },
      };
    }
    return result ? { status: 200, body: result } : staleResponse;
  }

  async function currentOutreachEvidence(req, row, expected) {
    const latest = store().prepare('SELECT record FROM case_evidence WHERE case_id = ? AND version = ?').get(row.id, expected);
    if (!latest) return false;
    const previous = JSON.parse(latest.record);
    if (!outreachTypes.has(previous.mismatch_type)) return false;
    const invoice = await caseInvoice(req, row, previous);
    return invoice && invoice.client_gstin === row.client_gstin && filingPeriod(invoice) === row.filing_period &&
      snapshot(invoice) === snapshot(previous) && await hasStatement(req, invoice, row.filing_period);
  }

  async function approveOutreach(req, id) {
    const row = readCase(store(), req, id);
    if (!row) return missingResponse;
    if (req.auth.case_role !== 'ca') return { status: 403, body: { error: 'Outreach approval requires a CA.' } };
    if (!mailbox) return { status: 503, body: { error: 'The firm mailbox is unavailable.' } };
    const approval = parseApproval(req.body, now());
    if (!approval || !mailbox.allows(req.auth.tenant, approval.recipient)) {
      return { status: 400, body: { error: 'A permitted test recipient, two messages, and a future reminder time are required.' } };
    }
    if (currentVersion(store(), row.id) !== approval.expected_version) return staleResponse;
    if (!await currentOutreachEvidence(req, row, approval.expected_version)) {
      return { status: 422, body: { error: 'Review current evidence and confirm coverage for this filing period before approving outreach.' } };
    }
    const result = transaction(connection => {
      if (currentVersion(connection, row.id) !== approval.expected_version) return null;
      const { contact } = responseBody(req, row).memory;
      if (contact && (!contact.active || contact.value !== approval.recipient)) return { contactChanged: true };
      if (!saveApproval(connection, row.id, approval, req.auth.user_id, now())) return false;
      connection.prepare('INSERT INTO outreach_contact_versions VALUES (?, ?)').run(row.id, contact?.revision ?? 0);
      return responseBody(req, row);
    });
    if (result?.contactChanged) return { status: 422, body: { error: 'Use the currently approved supplier contact.' } };
    if (result === false) return { status: 409, body: { error: 'This case already has an outreach approval.' } };
    return result ? { status: 201, body: result } : staleResponse;
  }

  function withdrawOutreach(req, id) {
    const row = readCase(store(), req, id);
    if (!row) return missingResponse;
    if (req.auth.case_role !== 'ca') return { status: 403, body: { error: 'Withdrawing outreach requires a CA.' } };
    const result = transaction(connection => {
      const withdrawn = connection.prepare('UPDATE case_outreach SET withdrawn_at = ?, next_poll_at = NULL WHERE case_id = ? AND withdrawn_at IS NULL')
        .run(now(), row.id);
      if (withdrawn.changes) recordCaseEvent(connection, row.id, 'outreach_withdrawn', req.auth.user_id);
      cancelPending(connection, row.id, now(), 'approval_withdrawn');
      return responseBody(req, row);
    });
    return { status: 200, body: result };
  }

  function queueEvidenceCheck(connection, id, deadline) {
    connection.prepare(`INSERT INTO case_agent_waits (case_id, due_at) VALUES (?, ?)
      ON CONFLICT (case_id) DO UPDATE SET due_at = MIN(case_agent_waits.due_at, excluded.due_at)`).run(id, deadline);
  }

  function readPriorPeriodStatus(connection, req, row, invoice) {
    const invNum = String(invoice?.invoice_number || '').trim().toUpperCase();
    const vendorGstin = String(invoice?.vendor_gstin || '').trim().toUpperCase();
    if (!row.filing_period || !invNum || !vendorGstin) {
      return { prior_cases: 0, open_in_prior_period: false, latest_prior_period: null, latest_status: null };
    }
    const prior = connection.prepare(`
      SELECT c.id, c.filing_period, e.version, e.record,
        (SELECT MAX(s.evidence_version) FROM case_signoffs s WHERE s.case_id = c.id) AS signed_version
      FROM cases c
      JOIN case_evidence e ON e.case_id = c.id AND e.version = (SELECT MAX(version) FROM case_evidence WHERE case_id = c.id)
      WHERE c.tenant = ? AND c.client_gstin = ? AND c.id != ?
        AND c.filing_period IS NOT NULL AND c.filing_period < ?
        AND UPPER(COALESCE(json_extract(e.record, '$.invoice_number'), '')) = ?
        AND UPPER(COALESCE(json_extract(e.record, '$.vendor_gstin'), '')) = ?
      ORDER BY c.filing_period DESC, c.created_at DESC
    `).all(req.auth.tenant, row.client_gstin, row.id, row.filing_period, invNum, vendorGstin);
    if (!prior.length) {
      return { prior_cases: 0, open_in_prior_period: false, latest_prior_period: null, latest_status: null };
    }
    const statusOf = entry => {
      const rec = JSON.parse(entry.record);
      if (!verified(rec)) return 'open';
      return entry.signed_version === entry.version ? 'closed' : 'awaiting_ca_signoff';
    };
    const statuses = prior.map(statusOf);
    return {
      prior_cases: prior.length,
      open_in_prior_period: statuses.some(s => s !== 'closed'),
      latest_prior_period: prior[0].filing_period,
      latest_status: statuses[0],
    };
  }

  async function investigate(req, row, automatic = false) {
    const dbConn = store();
    const version = currentVersion(dbConn, row.id);
    const previous = recordedEvidence(dbConn, row.id, version);
    const record = await caseInvoice(req, row, previous);
    if (!record && previous.data_source === 'imported_locally') return { localPending: true };
    const invoice = record?.client_gstin === row.client_gstin && filingPeriod(record) === row.filing_period ? record : null;
    const covered = Boolean(invoice && await hasStatement(req, invoice, row.filing_period));
    const outreach = readOutreach(dbConn, row.id);
    const manualCorrespondence = manualCorrespondenceEnabled ? readManualCorrespondence(dbConn, row.id) : null;
    const memory = readMemory(dbConn, req.auth.tenant, row.client_gstin, invoice);
    const observation = createHash('sha256').update(JSON.stringify([
      invoice && snapshot(invoice), covered, outreachObservation(outreach, manualCorrespondence), memory.playbook?.revision,
      ai?.policyKey(req.auth.tenant),
    ])).digest('hex');
    if (latestRun(dbConn, row.id)?.observed_hash === observation) return responseBody(req, row);
    const caseSummary = {
      evidence_version: version,
      case_status: verified(previous)
        ? (dbConn.prepare('SELECT 1 FROM case_signoffs WHERE case_id = ? AND evidence_version = ?').get(row.id, version) ? 'closed' : 'awaiting_ca_signoff')
        : 'open',
    };
    const scopedVendorHistory = vendorHistory && invoice?.vendor_gstin
      ? (vendorHistory(req, row.client_gstin, row.filing_period, invoice.vendor_gstin) ?? {
        total_invoices: 0, clean_matches: 0, mismatches: 0,
        missing_in_2b: 0, amount_mismatches: 0, timing_differences: 0, duplicate_claims: 0,
      })
      : { total_invoices: 0, clean_matches: 0, mismatches: 0, missing_in_2b: 0, amount_mismatches: 0, timing_differences: 0, duplicate_claims: 0 };
    const priorStatus = readPriorPeriodStatus(dbConn, req, row, invoice || previous);
    const step = await runCaseAgent({
      invoice, covered, period: row.filing_period, outreach, manualCorrespondence, memory,
      caseSummary, vendorHistory: scopedVendorHistory, priorPeriodStatus: priorStatus,
      choose: chooseCaseTool, ai, tenant: req.auth.tenant,
    });
    if (fixturePlanner) {
      if (step.source === 'gemini') step.source = 'fixture';
      step.steps = (step.steps || []).map(entry => ({
        ...entry,
        source: entry.source === 'gemini' ? 'scripted' : entry.source,
      }));
    }
    if (invoice?.data_source === 'imported_locally') {
      const fresh = await caseInvoice(req, row, invoice);
      if (!fresh || snapshot(fresh) !== snapshot(invoice)) return null;
    }
    return transaction(connection => {
      if (currentVersion(connection, row.id) !== version) return null;
      if (manualCorrespondenceEnabled &&
          JSON.stringify(readManualCorrespondence(connection, row.id)) !== JSON.stringify(manualCorrespondence)) return null;
      if (readMemory(connection, req.auth.tenant, row.client_gstin, invoice).playbook?.revision !== memory.playbook?.revision) return null;
      if (covered && invoice && appendEvidence(connection, req, row.id, version + 1, invoice) === false) return null;
      const current = currentVersion(connection, row.id);
      if (latestRun(connection, row.id)?.observed_hash !== observation) {
        connection.prepare(`INSERT INTO case_agent_runs (id, case_id, evidence_version, observed_hash, started_at, result)
          VALUES (?, ?, ?, ?, ?, ?)`).run(randomUUID(), row.id, current, observation, now(), JSON.stringify(step));
        const compactSteps = (step.steps || []).map(({ step: n, tool, args, summary, source: src, fallback_reason }) => ({
          step: n, tool, args, summary, source: src,
          ...(fallback_reason && { fallback_reason }),
        }));
        recordCaseEvent(connection, row.id, 'investigation_recorded', req.auth.user_id,
          { action: step.action, source: step.source, evidence_version: current, steps: compactSteps,
            ...(step.planner_provenance_version && { planner_provenance_version: step.planner_provenance_version }) });
      }
      if (['request_statement', 'wait_for_statement', 'request_corrected_source'].includes(step.action)) {
        queueEvidenceCheck(connection, row.id, now() + EVIDENCE_POLL_MS);
      } else if (automatic) {
        connection.prepare('DELETE FROM case_agent_waits WHERE case_id = ?').run(row.id);
      }
      return responseBody(req, readCase(connection, req, row.id));
    });
  }

  async function runInvestigation(req, id) {
    const row = readCase(store(), req, id);
    if (!row) return missingResponse;
    if (investigations.has(row.id) || investigations.size >= 4) {
      return { status: 409, body: { error: 'An investigation is already running. Reload the case shortly.' } };
    }
    investigations.add(row.id);
    try {
      const result = await investigate(req, row);
      if (result?.localPending) return localPendingResponse;
      return result ? { status: 200, body: result } : staleResponse;
    } finally {
      investigations.delete(row.id);
    }
  }

  const worker = createCaseBackgroundWorker({
    store,
    transaction,
    mailbox,
    now,
    evidencePollMs: EVIDENCE_POLL_MS,
    queueEvidenceCheck,
    currentOutreachEvidence,
    readMemory,
    investigate,
    investigations,
    demoMode,
    isVercel,
  });

  return {
    handler,
    firmClose,
    closePack,
    clientIntake,
    recordMemory(req, id) {
      return recordFirmMemory({ req, caseId: id, transaction, readCase, responseBody, now });
    },
    openOrFindCase,
    openCaseBatch,
    recordManualCorrespondence,
    getCaseByReconciliation,
    getCaseById,
    updateEvidence,
    approveOutreach,
    withdrawOutreach,
    runInvestigation,
    checkStorage: store,
    queueLocalEvidence(tenant, client, period) {
      if (!hasDatabase()) return;
      store().prepare(`INSERT INTO case_agent_waits (case_id, due_at)
        SELECT c.id, ? FROM cases c JOIN case_evidence e ON e.case_id = c.id
          AND e.version = (SELECT MAX(version) FROM case_evidence WHERE case_id = c.id)
        WHERE c.tenant = ? AND c.client_gstin = ? AND c.filing_period = ?
          AND json_extract(e.record, '$.data_source') = 'imported_locally'
        ON CONFLICT (case_id) DO UPDATE SET due_at = MIN(case_agent_waits.due_at, excluded.due_at)`)
        .run(now(), tenant, client, period);
    },
    archivedEvidence(req, id) {
      if (!req.auth.user_id || demoMode() || isVercel() || !hasDatabase()) return null;
      const row = findCase(req, id);
      if (!row) return null;
      const found = store().prepare(`SELECT record FROM case_evidence WHERE case_id = ?
        AND json_extract(record, '$.reconciliation_id') = ?
        AND (json_extract(record, '$.flag_type') = 'UNKNOWN_AMOUNT' OR json_extract(record, '$.mismatch_type') = 'DUPLICATE_CLAIM')
        ORDER BY version DESC LIMIT 1`).get(row.id, id);
      return found ? { ...JSON.parse(found.record), case_evidence_archived: true } : null;
    },
    tick: worker.tick,
    reset() {
      caseStore.reset();
      investigations.clear();
    },
    close: caseStore.close,
  };
}

module.exports = { createCaseService };
