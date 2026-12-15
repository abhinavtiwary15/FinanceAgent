const { createHash, randomUUID } = require('node:crypto');
const { formatCaseEvent } = require('./case-events');
const { installGstr3bChecks, readGstr3bCheck, recordGstr3bCheck } = require('./gstr3b-check');

const MAX_PACK_ROWS = 5000;
const MAX_PACK_BYTES = 3_500_000;

function installClosePacks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS close_packs (
      period_id TEXT NOT NULL REFERENCES close_periods(id), version INTEGER NOT NULL,
      digest TEXT NOT NULL, signer TEXT NOT NULL, signed_at TEXT NOT NULL, disposition TEXT NOT NULL,
      carry_period TEXT, payload TEXT NOT NULL,
      PRIMARY KEY (period_id, version)
    );
  `);
  installGstr3bChecks(db);
}

function previousPeriod(period) {
  const [year, month] = period.split('-').map(Number);
  return month === 1 ? String(year - 1).padStart(4, '0') + '-12' : `${period.slice(0, 5)}${String(month - 1).padStart(2, '0')}`;
}

function nextPeriod(period) {
  const [year, month] = period.split('-').map(Number);
  if (year === 9999 && month === 12) return null;
  return month === 12 ? String(year + 1).padStart(4, '0') + '-01' : `${period.slice(0, 5)}${String(month + 1).padStart(2, '0')}`;
}

const packReceiptColumns = `version, digest, signer, signed_at, carry_period,
  json_extract(payload, '$.coverage_qualification.unsupported_rows') AS unsupported_rows,
  json_extract(payload, '$.coverage_qualification.quarantined_adjustments') AS quarantined_adjustments`;

function packVersions(db, id) {
  return db.prepare(`SELECT ${packReceiptColumns} FROM close_packs
    WHERE period_id = ? ORDER BY version DESC`).all(id);
}

function latestPackForBoard(db, id, pair) {
  const signed = db.prepare(`SELECT ${packReceiptColumns},
    json_extract(payload, '$.inputs') AS signed_inputs FROM close_packs
    WHERE period_id = ? ORDER BY version DESC LIMIT 1`).get(id);
  if (!signed) return null;
  const { signed_inputs, ...receipt } = signed;
  if (!pair) return { ...receipt, source_coverage: 'unavailable' };
  const inputs = JSON.parse(signed_inputs) ?? [];
  const same = inputs.some(row => row.kind === 'pr' && row.id === pair.purchase.id) &&
    inputs.some(row => row.kind === 'gstr2b' && row.id === pair.statement.id);
  return { ...receipt, source_coverage: same ? 'same' : 'changed' };
}

function currentInputPair(source) {
  const purchase = source?.find(row => row.kind === 'pr');
  const statement = source?.find(row => row.kind === 'gstr2b');
  if (!purchase || !statement || [purchase, statement].some(row => ['failed', 'quarantined'].includes(row.status))) return null;
  const run = [purchase, statement].find(row => row.status === 'completed' &&
    row.counterpart_id === (row.kind === 'pr' ? statement.id : purchase.id));
  return run ? { purchase, statement, run } : null;
}

function matchesCurrentInputs(record, pair) {
  return Boolean(pair && record?.data_source === 'imported_locally' &&
    record.purchase_import_id === pair.purchase.id && record.statement_import_id === pair.statement.id);
}

function carriedInto(db, period, loadInputs) {
  const pack = db.prepare(`SELECT p.filing_period, r.version, r.carry_period, json_extract(r.payload, '$.unresolved') AS items
    FROM close_periods p JOIN close_packs r ON p.id = r.period_id
    WHERE p.tenant = ? AND p.client_gstin = ? AND p.filing_period < ?
    ORDER BY p.filing_period DESC, r.version DESC LIMIT 1`).get(period.tenant, period.client_gstin, period.filing_period);
  if (!pack || !pack.carry_period || pack.carry_period > period.filing_period) return [];
  const items = JSON.parse(pack.items);
  const signed = db.prepare(`SELECT c.id, c.filing_period, e.record FROM cases c
    JOIN case_signoffs s ON s.case_id = c.id
    JOIN case_evidence e ON e.case_id = c.id AND e.version = s.evidence_version
    WHERE c.tenant = ? AND c.client_gstin = ? AND s.evidence_version =
    (SELECT MAX(version) FROM case_evidence WHERE case_id = c.id)
    AND c.id IN (SELECT value FROM json_each(?))`)
    .all(period.tenant, period.client_gstin, JSON.stringify(items.map(item => item.case_id).filter(Boolean)));
  const periods = [...new Set(signed.map(row => row.filing_period))];
  const sources = periods.length ? loadInputs(periods.map(month => period.client_gstin + ':' + month)) ?? [] : [];
  const byPeriod = Map.groupBy(sources, row => row.filing_period);
  const resolved = new Set(signed.filter(row => matchesCurrentInputs(JSON.parse(row.record),
    currentInputPair(byPeriod.get(row.filing_period)))).map(row => row.id));
  return items.filter(item => !resolved.has(item.case_id)).map(item => ({ ...item, from_period: pack.filing_period, pack_version: pack.version }));
}

function getCaseHistory(db, period) {
  const scope = [period.tenant, period.client_gstin, period.filing_period];
  const join = name => `FROM ${name} t JOIN cases c ON c.id = t.case_id
    WHERE c.tenant = ? AND c.client_gstin = ? AND c.filing_period = ?`;
  const read = (table, order) => Map.groupBy(db.prepare(`SELECT t.* ${join(table)} ORDER BY ${order}`).all(...scope), row => row.case_id);
  const evidence = read('case_evidence', 't.case_id, t.version');
  const signoffs = read('case_signoffs', 't.case_id, t.evidence_version');
  const messages = read('case_outbox', 't.case_id, t.due_at, t.id');
  const outreach = read('case_outreach', 't.case_id');
  const contacts = read('outreach_contact_versions', 't.case_id');
  const handoffs = read('close_handoffs', 't.case_id, t.changed_at, t.id');
  const events = Map.groupBy(db.prepare(`SELECT t.*, ROW_NUMBER() OVER (PARTITION BY t.case_id ORDER BY t.sequence) AS event_number
    ${join('case_events')} ORDER BY t.case_id, t.sequence`).all(...scope), row => row.case_id);
  return db.prepare(`SELECT id, reconciliation_id, owner_user_id, created_at FROM cases
    WHERE tenant = ? AND client_gstin = ? AND filing_period = ? ORDER BY id`).all(...scope).map(row => ({
    ...row,
    evidence: evidence.get(row.id)?.map(item => ({ ...item, record: JSON.parse(item.record) })) ?? [],
    signoffs: signoffs.get(row.id) ?? [], outreach: outreach.get(row.id)?.[0] ?? null,
    approved_contact_revision: contacts.get(row.id)?.[0]?.contact_revision || null,
    messages: messages.get(row.id) ?? [], handoffs: handoffs.get(row.id) ?? [],
    events: events.get(row.id)?.map(formatCaseEvent) ?? [],
  }));
}

function buildPack(db, period, source, inputs, loadInputs) {
  if (!['reconciled', 'partial'].includes(inputs.coverage)) return null;
  const pair = currentInputPair(source);
  if (!pair?.run.result_json) return null;
  const result = JSON.parse(pair.run.result_json);
  if (!Array.isArray(result.rows) || result.rows.length > MAX_PACK_ROWS) return { too_large: true };
  if (result.rows.some(row => row.client_gstin !== period.client_gstin)) throw new Error('Unexpected client in reconciliation result.');
  const cases = getCaseHistory(db, period);
  const caseByReconciliation = new Map(cases.map(item => [item.reconciliation_id, item]));
  const liveByReconciliation = new Map(result.rows.map(item => [item.reconciliation_id, item]));
  const unresolved = new Map();
  for (const row of result.rows) {
    if (row.is_credit_adjustment && !row.flag_type) continue;
    if (row.mismatch_type === 'CLEAN_MATCH' && !row.flag_type) continue;
    const work = caseByReconciliation.get(row.reconciliation_id);
    unresolved.set(row.reconciliation_id, {
      reconciliation_id: row.reconciliation_id, invoice_number: row.invoice_number ?? null,
      case_id: work?.id ?? null, owner_user_id: work?.owner_user_id ?? period.owner_user_id,
      reason: row.flag_type || row.mismatch_type || 'Unclassified record',
      itc_at_risk: row.itc_at_risk ?? null,
    });
  }
  for (const work of cases) {
    if (unresolved.has(work.reconciliation_id)) continue;
    const latest = work.evidence.at(-1);
    const lookupId = latest?.record.case_resolution === 'duplicate_removed' ? latest.record.canonical_reconciliation_id : work.reconciliation_id;
    const live = liveByReconciliation.get(lookupId);
    if (live?.mismatch_type === 'CLEAN_MATCH' && matchesCurrentInputs(latest?.record, pair) && latest.record.invoice_id === live.invoice_id &&
        latest?.record.gstr2b_id === live.gstr2b_id && work.signoffs.at(-1)?.evidence_version === latest?.version) continue;
    unresolved.set(work.reconciliation_id, {
      reconciliation_id: work.reconciliation_id, invoice_number: latest?.record.invoice_number ?? null,
      case_id: work.id, owner_user_id: work.owner_user_id,
      reason: live?.mismatch_type === 'CLEAN_MATCH' ? 'Awaiting CA sign-off' : 'Case needs review against the latest imports',
      itc_at_risk: live?.itc_at_risk ?? null,
    });
  }
  for (const item of carriedInto(db, period, loadInputs)) {
    if (!unresolved.has(item.reconciliation_id)) unresolved.set(item.reconciliation_id, item);
  }
  const { tenant: _tenant, ...assignment } = period;
  const gstr3b = readGstr3bCheck(db, period.id);
  const payload = {
    assignment,
    ...(gstr3b && { gstr3b }),
    inputs: source.map(({ id, kind, committed_at, report_json }) => ({ id, kind, committed_at, report: JSON.parse(report_json) })),
    summary: result.summary, reconciled_at: result.scored_at, row_count: result.rows.length, rows: result.rows,
    cases, unresolved: [...unresolved.values()],
    ...(inputs.coverage === 'partial' ? { coverage_qualification: {
      unsupported_rows: inputs.skipped_rows,
      ...(inputs.quarantined_adjustments && { quarantined_adjustments: inputs.quarantined_adjustments }),
      description: inputs.blocker,
    } } : {}),
  };
  const text = JSON.stringify(payload);
  return Buffer.byteLength(text) > MAX_PACK_BYTES ? { too_large: true }
    : { payload, text, digest: createHash('sha256').update(text).digest('hex') };
}

function createClosePackService({ transaction, openPeriod, periodInputs, summarizeInputs, now }) {
  function packFor(db, req, period) {
    const sources = periodInputs(req, [period.client_gstin + ':' + period.filing_period], true);
    return buildPack(db, period, sources, summarizeInputs(sources), keys => periodInputs(req, keys));
  }

  const missing = { status: 404, body: { error: 'Close period or signed pack not found.' } };
  const unavailable = { status: 409, body: { error: 'Reconcile the latest register and statement before reviewing a pack.' } };
  const tooLarge = { status: 413, body: { error: 'The complete close pack exceeds the export limit.' } };

  function previewPack(req, periodId) {
    const result = transaction(db => {
      const period = openPeriod(db, req, periodId);
      if (!period) return null;
      return {
        pack: packFor(db, req, period),
        versions: packVersions(db, period.id),
        gstr3b: readGstr3bCheck(db, period.id),
        can_sign: req.auth.case_role === 'ca' && period.reviewer_user_id === req.auth.user_id,
      };
    });
    if (!result) return missing;
    if (result.pack?.too_large) return tooLarge;
    return {
      status: 200,
      body: {
        preview: result.pack?.payload ?? null,
        digest: result.pack?.digest ?? null,
        versions: result.versions,
        gstr3b: result.gstr3b,
        can_sign: result.can_sign,
      },
    };
  }

  function saveGstr3bCheck(req, periodId) {
    return transaction(db => {
      const period = openPeriod(db, req, periodId);
      if (!period) return missing;
      if (req.auth.case_role !== 'ca' || period.reviewer_user_id !== req.auth.user_id) {
        return { status: 403, body: { error: 'Only the assigned CA reviewer can record this cross-check.' } };
      }
      return recordGstr3bCheck({ db, period, user: req.auth.user_id, input: req.body, now });
    });
  }

  function signPack(req, periodId) {
    const { digest, disposition = '' } = req.body || {};
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
        typeof disposition !== 'string' || disposition.length > 1000) {
      return { status: 400, body: { error: 'A valid reviewed digest and disposition are required.' } };
    }
    const result = transaction(db => {
      const period = openPeriod(db, req, periodId);
      if (!period) return { status: 404 };
      if (req.auth.case_role !== 'ca' || req.auth.user_id !== period.reviewer_user_id) return { status: 403 };
      const pack = packFor(db, req, period);
      if (!pack) return { status: 409 };
      if (pack.too_large) return { status: 413 };
      if (pack.digest !== digest) return { status: 412 };
      if (pack.payload.coverage_qualification && !disposition.trim()) {
        return { status: 422, error: 'Record how the excluded source rows will be reviewed before signing this qualified pack.' };
      }
      const latest = packVersions(db, period.id)[0];
      if (latest?.digest === digest) return { status: 200, receipt: latest };
      const carry = pack.payload.unresolved.length ? nextPeriod(period.filing_period) : null;
      if (pack.payload.unresolved.length && (!carry || !disposition.trim())) return { status: 422 };
      const signedAt = new Date(now()).toISOString();
      const version = (latest?.version ?? 0) + 1;
      db.prepare('INSERT INTO close_packs VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(period.id, version, digest,
        req.auth.user_id, signedAt, disposition.trim(), carry, pack.text);
      if (carry) {
        db.prepare(`INSERT INTO close_periods (id, tenant, client_gstin, filing_period, created_at)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT (tenant, client_gstin, filing_period) DO NOTHING`)
          .run(randomUUID(), period.tenant, period.client_gstin, carry, signedAt);
        const nextRow = db.prepare('SELECT id FROM close_periods WHERE tenant = ? AND client_gstin = ? AND filing_period = ?')
          .get(period.tenant, period.client_gstin, carry);
        if (nextRow) {
          db.prepare(`INSERT INTO close_assignments (period_id, owner_user_id, reviewer_user_id, due_date, revision)
            VALUES (?, ?, ?, '', 1) ON CONFLICT(period_id) DO NOTHING`)
            .run(nextRow.id, period.owner_user_id || req.auth.user_id, req.auth.user_id);
        }
      }
      return { status: 201, receipt: packVersions(db, period.id)[0] };
    });
    if (result.status === 404) return missing;
    if (result.status === 409) return unavailable;
    if (result.status === 413) return tooLarge;
    if (!result.receipt) {
      return {
        status: result.status,
        body: {
          error: result.error || ({
            403: 'Only the assigned CA reviewer can sign the pack.',
            412: 'Inputs or case history changed. Review the latest pack.',
            422: 'Explain how the outstanding work will carry into the next filing period.',
          })[result.status],
        },
      };
    }
    return { status: result.status, body: result.receipt };
  }

  function readPackVersion(req, periodId, version) {
    if (!/^[1-9]\d{0,8}$/.test(version)) return missing;
    const result = transaction(db => {
      const period = openPeriod(db, req, periodId);
      return period && db.prepare(`SELECT version, digest, signer, signed_at, disposition, carry_period, payload
        FROM close_packs WHERE period_id = ? AND version = ?`).get(period.id, Number(version));
    });
    if (!result) return missing;
    return {
      status: 200,
      attachment: 'FinAgent-close-' + periodId + '-v' + result.version + '.json',
      body: { ...result, payload: JSON.parse(result.payload) },
    };
  }

  return { previewPack, signPack, readPackVersion, saveGstr3bCheck };
}

module.exports = { installClosePacks, createClosePackService, packVersions, latestPackForBoard, carriedInto, currentInputPair, matchesCurrentInputs };
