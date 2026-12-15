const { existsSync, mkdirSync } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { getDirsConfig, getReviewRedisConfig, isDemoMode, isVercel } = require('../config/env');

const statuses = new Set(['open', 'accepted', 'escalated']);
const idPattern = /^[a-f0-9]{64}$/;

function createReviewStore({ dataDir, demoMode = isDemoMode, reviewRedis = getReviewRedisConfig() } = {}) {
  let database;
  const remoteUrl = reviewRedis?.url || null;
  const remoteToken = reviewRedis?.token || null;

  async function remote(command) {
    const response = await fetch(remoteUrl, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + remoteToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error('Review storage request failed.');
    const payload = await response.json();
    if (payload.error || !Object.hasOwn(payload, 'result')) throw new Error('Review storage response failed.');
    return payload.result;
  }

  function reviewDirectory() {
    const dirs = getDirsConfig(process.env, dataDir);
    return dirs.reviewDir;
  }

  function store() {
    if (database) return database;
    const { DatabaseSync } = require('node:sqlite');
    const directory = reviewDirectory();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    database = new DatabaseSync(path.join(directory, 'reviews.sqlite'));
    database.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 250;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS reviews (
        tenant TEXT NOT NULL, client_gstin TEXT NOT NULL, reconciliation_id TEXT NOT NULL,
        status TEXT NOT NULL, note TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant, client_gstin, reconciliation_id)
      )
    `);
    return database;
  }

  async function readOrWriteReview(req, { findInvoice, writing, reconciliation_id, status, note }) {
    const invoice = await findInvoice(req, reconciliation_id);
    if (!invoice) return { statusCode: 404, body: { error: 'Reconciliation record not found.' } };
    if (demoMode() || (isVercel() && !(remoteUrl && remoteToken))) {
      return {
        statusCode: 503,
        body: { error: 'Durable review storage is unavailable in this deployment.', code: 'REVIEW_STORAGE_UNAVAILABLE' },
      };
    }
    const scope = [req.auth.tenant, invoice.client_gstin, reconciliation_id];
    const initial = { status: 'open', note: '', updated_at: null };
    if (isVercel()) {
      const key = 'decisionforge:review:' + createHash('sha256').update(JSON.stringify(scope)).digest('hex');
      if (writing) {
        const result = { status, note, updated_at: new Date().toISOString() };
        if (await remote(['SET', key, JSON.stringify(result)]) !== 'OK') throw new Error('Review write failed.');
        return { statusCode: 200, body: result };
      }
      const result = await remote(['GET', key]);
      return { statusCode: 200, body: result === null ? initial : JSON.parse(result) };
    }
    if (writing) {
      const updated_at = new Date().toISOString();
      store().prepare(`INSERT INTO reviews VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (tenant, client_gstin, reconciliation_id)
        DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at`)
        .run(...scope, status, note, updated_at);
    }
    const result = store().prepare(`SELECT status, note, updated_at FROM reviews
      WHERE tenant = ? AND client_gstin = ? AND reconciliation_id = ?`).get(...scope);
    return { statusCode: 200, body: result || initial };
  }

  return {
    statuses,
    idPattern,
    readOrWriteReview,
    reset() {
      if (database || existsSync(path.join(reviewDirectory(), 'reviews.sqlite'))) {
        store().prepare('DELETE FROM reviews').run();
      }
    },
    close() {
      if (database) {
        database.close();
        database = null;
      }
    },
  };
}

module.exports = { createReviewStore, statuses, idPattern };
