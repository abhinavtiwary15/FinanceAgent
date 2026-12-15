const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { getIntakeOrigin } = require('../config/env');
const { createRateLimiter } = require('../middleware/rate-limit');

const KINDS = ['pr', 'gstr2b'];
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[0-9a-f]{12}$/;
const LINK_AGE = 7 * 24 * 60 * 60 * 1000;
const hash = value => createHash('sha256').update(value).digest('hex');

function clientIntakeOrigin() {
  return getIntakeOrigin();
}

function installClientIntake(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS client_intake_requests (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, period_id TEXT NOT NULL REFERENCES close_periods(id),
      kinds TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      revoked_at INTEGER, revoked_by TEXT
    );
    CREATE INDEX IF NOT EXISTS intake_by_period ON client_intake_requests(period_id, created_at);
  `);
}

function createIntakeService({ store, transaction, openPeriod, imports, origin, tenant, now }) {
  const allowed = req => origin && req.auth.tenant === tenant;
  const limitPublicIntake = createRateLimiter(60, 4096);

  function rowToRequest(row) {
    return {
      id: row.id,
      client: row.client_gstin,
      period: row.filing_period,
      kinds: JSON.parse(row.kinds),
      expires_at: row.expires_at,
    };
  }

  function authorize(req, res, kind) {
    if (!origin) {
      res.status(503).json({ error: 'Client upload links are unavailable in this deployment.' });
      return null;
    }
    if (req.get('Origin') && req.get('Origin') !== origin) {
      res.status(404).json({ error: 'This upload link is invalid, expired, or revoked.' });
      return null;
    }
    const secret = /^Intake ([a-zA-Z0-9_-]{43})$/.exec(req.get('Authorization') || '')?.[1];
    if (!secret) {
      res.status(404).json({ error: 'This upload link is invalid, expired, or revoked.' });
      return null;
    }
    const row = store().prepare(`SELECT r.*, p.client_gstin, p.filing_period FROM client_intake_requests r
      JOIN close_periods p ON p.id = r.period_id
      WHERE r.token_hash = ? AND p.tenant = ? AND r.expires_at > ? AND r.revoked_at IS NULL`)
      .get(hash(secret), tenant, now());
    if (!row) {
      res.status(404).json({ error: 'This upload link is invalid, expired, or revoked.' });
      return null;
    }
    const request = rowToRequest(row);
    if (kind && !request.kinds.includes(kind)) {
      res.status(404).json({ error: 'This upload link is invalid, expired, or revoked.' });
      return null;
    }
    return request;
  }

  function listRequests(req, periodId) {
    if (!allowed(req)) return { status: 503, body: { error: 'Client upload links are unavailable in this deployment.' } };
    const period = openPeriod(store(), req, periodId);
    if (!period) return { status: 404, body: { error: 'Close period or request not found.' } };
    const data = store().prepare(`SELECT id, kinds, created_by, created_at, expires_at, revoked_at, revoked_by
      FROM client_intake_requests WHERE period_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20`).all(period.id)
      .map(row => ({
        ...row,
        kinds: JSON.parse(row.kinds),
        receipts: imports.intakeReceipts(rowToRequest({ ...row, ...period, id: row.id })),
      }));
    return { status: 200, body: { data, can_manage: req.auth.case_role === 'ca' } };
  }

  function createRequest(req, periodId, kinds) {
    if (!allowed(req)) return { status: 503, body: { error: 'Client upload links are unavailable in this deployment.' } };
    if (req.auth.case_role !== 'ca') return { status: 403, body: { error: 'A CA must create the upload link.' } };
    if (!Array.isArray(kinds) || !kinds.length || kinds.length > KINDS.length ||
        new Set(kinds).size !== kinds.length || kinds.some(kind => !KINDS.includes(kind))) {
      return { status: 400, body: { error: 'Select the documents to request.' } };
    }
    const period = openPeriod(store(), req, periodId);
    if (!period) return { status: 404, body: { error: 'Close period or request not found.' } };
    const secret = randomBytes(32).toString('base64url');
    const id = randomUUID();
    const created = now();
    const expires = created + LINK_AGE;
    transaction(db => {
      db.prepare(`INSERT INTO client_intake_requests (id, token_hash, period_id, kinds, created_by, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, hash(secret), period.id, JSON.stringify(kinds), req.auth.user_id, created, expires);
    });
    return { status: 201, body: { id, expires_at: expires, url: origin + '/#/intake/' + secret } };
  }

  function revokeRequest(req, periodId, requestId) {
    if (!allowed(req)) return { status: 503, body: { error: 'Client upload links are unavailable in this deployment.' } };
    if (req.auth.case_role !== 'ca') return { status: 403, body: { error: 'A CA must revoke the upload link.' } };
    const period = openPeriod(store(), req, periodId);
    if (!period || !UUID.test(requestId)) return { status: 404, body: { error: 'Close period or request not found.' } };
    const result = store().prepare(`UPDATE client_intake_requests SET revoked_at = COALESCE(revoked_at, ?),
      revoked_by = COALESCE(revoked_by, ?) WHERE id = ? AND period_id = ?`).run(now(), req.auth.user_id, requestId, period.id);
    if (!result.changes) return { status: 404, body: { error: 'Close period or request not found.' } };
    return { status: 200, body: { id: requestId, revoked: true } };
  }

  return {
    limitPublicIntake,
    authorize,
    listRequests,
    createRequest,
    revokeRequest,
    receivePublicUpload: () => imports.receiveIntake(authorize),
    intakeReceipts: request => imports.intakeReceipts(request),
  };
}

module.exports = { clientIntakeOrigin, installClientIntake, createIntakeService };
