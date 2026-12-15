const { randomUUID } = require('node:crypto');
const { GSTIN } = require('../middleware/read-cache');
const { installClosePacks, latestPackForBoard, carriedInto, currentInputPair, matchesCurrentInputs } = require('./close-pack');
const { installClientIntake } = require('./client-intake');

const month = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const date = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = value => typeof value === 'string' && date.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function installFirmClose(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS close_assignments (
      period_id TEXT PRIMARY KEY REFERENCES close_periods(id), owner_user_id TEXT NOT NULL,
      reviewer_user_id TEXT NOT NULL, due_date TEXT NOT NULL, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS close_handoffs (
      id TEXT PRIMARY KEY, period_id TEXT REFERENCES close_periods(id),
      case_id TEXT REFERENCES cases(id), previous_owner TEXT, next_owner TEXT NOT NULL,
      actor_user_id TEXT NOT NULL, note TEXT NOT NULL, changed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS close_period_scope ON close_periods(tenant, client_gstin, filing_period);
    CREATE INDEX IF NOT EXISTS case_period_scope ON cases(tenant, client_gstin, filing_period);
    CREATE INDEX IF NOT EXISTS close_period_handoffs ON close_handoffs(period_id, changed_at);
    CREATE INDEX IF NOT EXISTS close_case_handoffs ON close_handoffs(case_id, changed_at);

    UPDATE close_assignments AS a SET due_date = ''
    WHERE a.revision = 1 AND NOT EXISTS (SELECT 1 FROM close_handoffs h WHERE h.period_id = a.period_id)
      AND EXISTS (SELECT 1 FROM close_periods p WHERE p.id = a.period_id
        AND a.due_date = strftime('%Y-%m-20', p.filing_period || '-01', '+1 month'));
  `);
  installClosePacks(db);
  installClientIntake(db);
}

function caseBlocker(row) {
  if (row.status === 'closed') return null;
  if (row.status === 'awaiting_ca_signoff') return 'Awaiting CA sign-off';
  if (row.expired_outreach) return 'Outreach approval expired';
  if (row.escalated || row.delivery_review) return 'Outreach needs manual review';
  return ({
    request_statement: 'Missing filing-period statement',
    request_corrected_source: 'Corrected intake document needed',
    wait_for_statement: 'Awaiting fresh statement evidence',
    assign_internal_review: 'Internal preparer review',
    prepare_outreach: 'Vendor follow-up needs approval',
    escalate: 'Investigation needs manual review',
  })[row.action] || 'Investigation open';
}

function summarizeInputs(inputs) {
  if (inputs === null) return { coverage: 'unavailable', summary: null, blocker: 'Local source coverage unavailable' };
  const pr = inputs.find(row => row.kind === 'pr');
  const statement = inputs.find(row => row.kind === 'gstr2b');
  if (!pr || !statement) return { coverage: 'missing', summary: null, blocker: !pr && !statement
    ? 'Missing purchase register and GSTR-2B' : !pr ? 'Missing purchase register' : 'Missing GSTR-2B statement' };
  if ([pr, statement].some(row => ['failed', 'quarantined'].includes(row.status))) {
    return { coverage: 'blocked', summary: null, blocker: 'Latest file needs import review' };
  }
  const paired = currentInputPair(inputs)?.run;
  if (!paired?.summary) return { coverage: 'processing', summary: null, blocker: 'Latest inputs are awaiting reconciliation' };
  const summary = JSON.parse(paired.summary);
  const skipped = [pr, statement].reduce((total, input) =>
    total + (Number.isSafeInteger(input.skipped_rows) && input.skipped_rows > 0 ? input.skipped_rows : 0), 0);
  const quarantined = statement.quarantined_adjustments ?? 0;
  if (skipped || quarantined) {
    const exclusions = [
      skipped && `${skipped} unsupported source row${skipped === 1 ? '' : 's'} excluded`,
      quarantined && `${quarantined} statement adjustment${quarantined === 1 ? '' : 's'} quarantined`,
    ].filter(Boolean);
    return {
      coverage: 'partial', summary, skipped_rows: skipped,
      ...(quarantined && { quarantined_adjustments: quarantined }),
      blocker: 'Partial coverage: ' + exclusions.join(', '),
    };
  }
  return { coverage: 'reconciled', summary, blocker: null };
}

function createFirmCloseService({ transaction, readCase, periodInputs, responseBody, now }) {
  const scope = req => [req.auth.tenant, JSON.stringify(req.auth.clients)];
  const openPeriod = (db, req, id) => db.prepare(`SELECT p.*, a.owner_user_id, a.reviewer_user_id, NULLIF(a.due_date, '') AS due_date,
    COALESCE(a.revision, 0) AS revision FROM close_periods p LEFT JOIN close_assignments a ON a.period_id = p.id
    WHERE p.id = ? AND p.tenant = ? AND p.client_gstin IN (SELECT value FROM json_each(?))`).get(id, ...scope(req));
  const forbidden = { status: 403, body: { error: 'Only a CA may assign close periods or hand off cases.' } };
  const notFound = { status: 404, body: { error: 'Close period or case not found.' } };
  const conflict = { status: 409, body: { error: 'Ownership changed. Reload before trying again.' } };

  function handoffs(db, column, id) {
    return db.prepare(`SELECT previous_owner, next_owner, actor_user_id, note, changed_at
      FROM close_handoffs WHERE ${column} = ? ORDER BY changed_at DESC, rowid DESC LIMIT 20`).all(id);
  }

  function readPeriodCases(db, row, pair, { offset = 0, search = '' } = {}) {
    const scopedCases = `
      WITH current AS (
        SELECT c.*, e.version, e.captured_at,
          json_extract(e.record, '$.mismatch_type') AS mismatch,
          json_extract(e.record, '$.invoice_number') AS invoice_number,
          json_extract(e.record, '$.vendor_gstin') AS vendor_gstin,
          json_extract(e.record, '$.flag_type') AS flag_type,
          json_extract(e.record, '$.itc_at_risk') AS itc_at_risk,
          json_extract(e.record, '$.data_source') AS data_source,
          json_extract(e.record, '$.purchase_import_id') AS purchase_import_id,
          json_extract(e.record, '$.statement_import_id') AS statement_import_id,
          CASE WHEN s.evidence_version IS NOT NULL THEN 'closed'
          WHEN json_extract(e.record, '$.mismatch_type') = 'CLEAN_MATCH'
           AND json_extract(e.record, '$.invoice_id') IS NOT NULL
           AND json_extract(e.record, '$.gstr2b_id') IS NOT NULL THEN 'awaiting_ca_signoff' ELSE 'open' END AS status
        FROM cases c
        JOIN case_evidence e ON e.case_id = c.id AND e.version = (SELECT MAX(version) FROM case_evidence WHERE case_id = c.id)
        LEFT JOIN case_signoffs s ON s.case_id = c.id AND s.evidence_version = e.version
        WHERE c.tenant = ? AND c.client_gstin = ? AND c.filing_period = ?
      ), filtered AS (
        SELECT * FROM current
        WHERE ? = '' OR instr(upper(invoice_number), ?) > 0 OR instr(upper(vendor_gstin), ?) > 0
      )`;
    const params = [row.tenant, row.client_gstin, row.filing_period, search, search, search];
    const cases = db.prepare(`${scopedCases}
      SELECT id, reconciliation_id, invoice_number, vendor_gstin, flag_type, mismatch, itc_at_risk, status, owner_user_id, captured_at, created_at,
        data_source, purchase_import_id, statement_import_id,
        (SELECT json_extract(result, '$.action') FROM case_agent_runs WHERE case_id = filtered.id AND evidence_version = filtered.version
          ORDER BY started_at DESC, rowid DESC LIMIT 1) AS action,
        EXISTS(SELECT 1 FROM case_outreach WHERE case_id = filtered.id AND escalated_at IS NOT NULL) AS escalated,
        EXISTS(SELECT 1 FROM case_outbox WHERE case_id = filtered.id AND state = 'needs_review') AS delivery_review,
        EXISTS(SELECT 1 FROM case_outbox WHERE case_id = filtered.id AND reason = 'approval_window_expired') AS expired_outreach,
        COUNT(*) OVER() AS total_cases, MAX(captured_at) OVER() AS last_evidence_at
      FROM filtered ORDER BY status = 'closed', itc_at_risk DESC NULLS LAST, created_at, id LIMIT 21 OFFSET ?
    `).all(...params, offset);
    const visibleCases = cases.slice(0, 20);
    const caseCount = cases[0]?.total_cases ?? (offset > 0
      ? db.prepare(`${scopedCases} SELECT COUNT(*) AS total FROM filtered`).get(...params).total : 0);
    return {
      case_count: caseCount,
      last_evidence_at: cases[0]?.last_evidence_at ?? null,
      next_offset: cases.length > 20 ? offset + 20 : null,
      cases: visibleCases.map(({ total_cases: _count, last_evidence_at: _time, ...entry }) => {
        if (entry.data_source === 'imported_locally' && !matchesCurrentInputs(entry, pair)) {
          return { ...entry, status: 'open', blocker: 'Review latest import evidence' };
        }
        return { ...entry, blocker: caseBlocker(entry) };
      }),
    };
  }

  function listPeriodCases(req, id) {
    const offset = Number(req.query.offset ?? 0);
    const search = req.query.search?.trim().toUpperCase() ?? '';
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
      return { status: 400, body: { error: 'Invalid case page offset.' } };
    }
    const result = transaction(db => {
      const period = openPeriod(db, req, id);
      if (!period) return null;
      const pair = currentInputPair(periodInputs(req, [period.client_gstin + ':' + period.filing_period]));
      return readPeriodCases(db, period, pair, { offset, search });
    });
    return result ? { status: 200, body: result } : notFound;
  }

  function listClosePeriods(req, rawOffset) {
    const { client_gstin, filing_period, assignment } = req.query ?? {};
    const offset = Number(rawOffset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000 || Array.isArray(rawOffset)) {
      return { status: 400, body: { error: 'Invalid close board offset.' } };
    }
    const client = client_gstin?.toUpperCase() ?? null;
    if (client && !req.auth.clients.includes(client)) {
      return { status: 403, body: { error: 'Client is outside your assigned scope.' } };
    }
    const mine = assignment === 'mine';
    const user = req.auth.user_id ?? null;
    const snapshot = transaction(db => {
      const periods = db.prepare(`SELECT p.id FROM close_periods p LEFT JOIN close_assignments a ON a.period_id = p.id
        WHERE p.tenant = ? AND p.client_gstin IN (SELECT value FROM json_each(?))
          AND (? IS NULL OR p.client_gstin = ?)
          AND (? IS NULL OR p.filing_period = ?)
          AND (? = 0 OR a.owner_user_id = ? OR a.reviewer_user_id = ?)
        ORDER BY NULLIF(a.due_date, '') IS NULL, NULLIF(a.due_date, ''), p.filing_period DESC, p.id LIMIT 26 OFFSET ?`)
        .all(...scope(req), client, client, filing_period ?? null, filing_period ?? null, Number(mine), user, user, offset);
      const rows = periods.slice(0, 25).map(({ id }) => openPeriod(db, req, id));
      const keys = rows.map(row => row.client_gstin + ':' + row.filing_period);
      const imports = keys.length ? periodInputs(req, keys) : [];
      const data = rows.map(({ tenant: _tenant, ...row }) => {
        const source = imports?.filter(input => input.client === row.client_gstin && input.filing_period === row.filing_period) ?? null;
        const inputs = summarizeInputs(source);
        const pair = currentInputPair(source);
        const cases = readPeriodCases(db, { ...row, tenant: req.auth.tenant }, pair);
        return {
          ...row,
          inputs,
          source_files: source,
          case_count: cases.case_count,
          cases_truncated: cases.next_offset !== null,
          latest_pack: latestPackForBoard(db, row.id, pair),
          carried: carriedInto(db, { ...row, tenant: req.auth.tenant }, keys => periodInputs(req, keys)),
          last_evidence_at: cases.last_evidence_at,
          handoffs: handoffs(db, 'period_id', row.id),
          cases: cases.cases,
        };
      });
      return { data, next_offset: periods.length > 25 ? offset + 25 : null };
    });
    return { status: 200, body: { ...snapshot, can_manage: req.auth.case_role === 'ca', clients: req.auth.clients } };
  }

  function listMembers(req, client) {
    if (!req.auth.clients.includes(client)) return notFound;
    return { status: 200, body: req.caseMembers(client) };
  }

  function assignPeriod(req) {
    if (req.auth.case_role !== 'ca') return forbidden;
    const { client_gstin, filing_period, owner_user_id, reviewer_user_id, due_date, expected_revision, note = '' } = req.body || {};
    if (typeof client_gstin !== 'string' || !GSTIN.test(client_gstin) || typeof filing_period !== 'string' ||
        !month.test(filing_period) || !isoDate(due_date) || !Number.isSafeInteger(expected_revision) || expected_revision < 0 ||
        typeof note !== 'string' || note.length > 1000) {
      return { status: 400, body: { error: 'A client, filing period, due date and revision are required.' } };
    }
    if (!req.auth.clients.includes(client_gstin)) return notFound;
    const members = req.caseMembers(client_gstin);
    if (!members.some(member => member.user_id === owner_user_id) ||
        !members.some(member => member.user_id === reviewer_user_id && member.role === 'ca')) {
      return { status: 400, body: { error: 'Choose an authorized owner and CA reviewer for this client.' } };
    }
    const result = transaction(db => {
      const existing = db.prepare('SELECT id FROM close_periods WHERE tenant = ? AND client_gstin = ? AND filing_period = ?')
        .get(req.auth.tenant, client_gstin, filing_period);
      const previous = existing && openPeriod(db, req, existing.id);
      if ((previous?.revision ?? 0) !== expected_revision) return null;
      const id = existing?.id || randomUUID();
      const at = new Date(now()).toISOString();
      if (!existing) {
        db.prepare('INSERT INTO close_periods (id, tenant, client_gstin, filing_period, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(id, req.auth.tenant, client_gstin, filing_period, at);
      }
      db.prepare(`INSERT INTO close_assignments VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(period_id) DO UPDATE SET owner_user_id = excluded.owner_user_id, reviewer_user_id = excluded.reviewer_user_id,
          due_date = excluded.due_date, revision = excluded.revision`)
        .run(id, owner_user_id, reviewer_user_id, due_date, expected_revision + 1);
      db.prepare(`INSERT INTO close_handoffs (id, period_id, previous_owner, next_owner, actor_user_id, note, changed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), id, previous?.owner_user_id ?? null, owner_user_id, req.auth.user_id, note, at);
      return { id, revision: expected_revision + 1 };
    });
    return result ? { status: expected_revision ? 200 : 201, body: result } : conflict;
  }

  function handoffCase(req, caseId) {
    if (req.auth.case_role !== 'ca') return forbidden;
    const { owner_user_id, expected_owner, note } = req.body || {};
    if (typeof note !== 'string' || !note.trim() || note.length > 1000) {
      return { status: 400, body: { error: 'Enter a handoff note of up to 1,000 characters.' } };
    }
    const result = transaction(db => {
      const row = readCase(db, req, caseId);
      if (!row) return { code: 'missing' };
      if (row.owner_user_id !== expected_owner) return { code: 'conflict' };
      if (!req.caseMembers(row.client_gstin).some(member => member.user_id === owner_user_id) || owner_user_id === expected_owner) {
        return { code: 'invalid' };
      }
      db.prepare('UPDATE cases SET owner_user_id = ? WHERE id = ?').run(owner_user_id, row.id);
      db.prepare(`INSERT INTO close_handoffs (id, case_id, previous_owner, next_owner, actor_user_id, note, changed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), row.id, expected_owner, owner_user_id, req.auth.user_id, note.trim(), new Date(now()).toISOString());
      return responseBody(req, { ...row, owner_user_id });
    });
    if (result.code === 'missing') return notFound;
    if (result.code === 'conflict') return conflict;
    if (result.code === 'invalid') return { status: 400, body: { error: 'Choose a different authorized case owner.' } };
    return { status: 200, body: result };
  }

  return {
    openPeriod,
    summarizeInputs,
    caseHandoffs: (db, id) => handoffs(db, 'case_id', id),
    listClosePeriods,
    listPeriodCases,
    listMembers,
    assignPeriod,
    handoffCase,
  };
}

module.exports = { installFirmClose, createFirmCloseService, summarizeInputs, caseBlocker };
