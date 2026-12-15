const { GSTIN } = require('../middleware/read-cache');
const { address } = require('./case-outreach');

const classifications = new Set(['TIMING_DIFFERENCE', 'MISSING_IN_2B', 'AMOUNT_MISMATCH',
  'MISSING_IN_REGISTER', 'DUPLICATE_CLAIM']);
const playbookActions = ['standard', 'internal_review', 'escalate'];

function installFirmMemory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS firm_memory_versions (
      tenant TEXT NOT NULL, client_gstin TEXT NOT NULL, kind TEXT NOT NULL, scope_key TEXT NOT NULL,
      revision INTEGER NOT NULL, value TEXT NOT NULL, source TEXT NOT NULL,
      approved_by TEXT NOT NULL, approved_at TEXT NOT NULL, active INTEGER NOT NULL,
      PRIMARY KEY (tenant, client_gstin, kind, scope_key, revision)
    );
    CREATE TABLE IF NOT EXISTS outreach_contact_versions (
      case_id TEXT PRIMARY KEY REFERENCES case_outreach(case_id), contact_revision INTEGER NOT NULL
    );
  `);
}

function memoryKey(record, kind) {
  if (kind === 'contact' && typeof record?.vendor_gstin === 'string' && GSTIN.test(record.vendor_gstin)) return record.vendor_gstin;
  if (kind === 'playbook' && classifications.has(record?.mismatch_type)) return record.mismatch_type;
  return null;
}

function latestMemory(db, tenant, client, kind, key) {
  if (!key) return null;
  return db.prepare(`SELECT revision, value, source, approved_by, approved_at, active FROM firm_memory_versions
    WHERE tenant = ? AND client_gstin = ? AND kind = ? AND scope_key = ?
    ORDER BY revision DESC LIMIT 1`).get(tenant, client, kind, key) || null;
}

function readMemory(db, tenant, client, record) {
  const contact = memoryKey(record, 'contact');
  const playbook = memoryKey(record, 'playbook');
  return {
    vendor_gstin: contact,
    mismatch_type: playbook,
    contact: latestMemory(db, tenant, client, 'contact', contact),
    playbook: latestMemory(db, tenant, client, 'playbook', playbook),
  };
}

function recordFirmMemory({ req, caseId, transaction, readCase, responseBody, now }) {
  if (req.auth.case_role !== 'ca') return { status: 403, body: { error: 'A CA must approve firm memory.' } };
  const { kind, expected_revision, value, source, active = true } = req.body || {};
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!['contact', 'playbook'].includes(kind) || !Number.isSafeInteger(expected_revision) || expected_revision < 0 ||
      typeof active !== 'boolean' || typeof source !== 'string' || !source.trim() || source.length > 500 ||
      (active && (kind === 'contact' ? normalized.length > 254 || !address.test(normalized) : !playbookActions.includes(normalized)))) {
    return { status: 400, body: { error: 'Choose a valid contact or playbook and record the approval source.' } };
  }
  const result = transaction(db => {
    const row = readCase(db, req, caseId);
    if (!row) return { status: 404, error: 'Case not found.' };
    const current = db.prepare('SELECT record FROM case_evidence WHERE case_id = ? ORDER BY version DESC LIMIT 1').get(row.id);
    const key = memoryKey(JSON.parse(current.record), kind);
    if (!key) return { status: 422, error: 'The current evidence has no valid scope for this memory.' };
    const previous = latestMemory(db, req.auth.tenant, row.client_gstin, kind, key);
    if ((previous?.revision ?? 0) !== expected_revision || (!active && !previous?.active)) {
      return { status: 409, error: 'Firm memory changed. Reload the case before approving.' };
    }
    db.prepare(`INSERT INTO firm_memory_versions
      (tenant, client_gstin, kind, scope_key, revision, value, source, approved_by, approved_at, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.auth.tenant, row.client_gstin, kind, key, expected_revision + 1,
      active ? normalized.toLowerCase() : previous.value, source.trim(), req.auth.user_id, new Date(now()).toISOString(), Number(active));
    return { status: 201, data: responseBody(req, row) };
  });
  return { status: result.status, body: result.data || { error: result.error } };
}

module.exports = { installFirmMemory, readMemory, recordFirmMemory };
