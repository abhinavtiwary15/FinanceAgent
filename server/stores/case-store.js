const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { getDirsConfig } = require('../config/env');

function openCaseStore({ dataDir, installers = [] }) {
  let db;
  const dirs = getDirsConfig(process.env, dataDir);
  const directory = dirs.caseDir;
  const database = path.join(directory, 'cases.sqlite');

  function store() {
    if (db) return db;
    const { DatabaseSync } = require('node:sqlite');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const connection = new DatabaseSync(database);
    try {
      connection.exec(`
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 500;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS close_periods (
          id TEXT PRIMARY KEY, tenant TEXT NOT NULL, client_gstin TEXT NOT NULL,
          filing_period TEXT NOT NULL, created_at TEXT NOT NULL,
          UNIQUE (tenant, client_gstin, filing_period)
        );
        CREATE TABLE IF NOT EXISTS cases (
          id TEXT PRIMARY KEY, tenant TEXT NOT NULL, client_gstin TEXT NOT NULL,
          reconciliation_id TEXT NOT NULL, filing_period TEXT, owner_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (tenant, client_gstin, reconciliation_id)
        );
        CREATE TABLE IF NOT EXISTS case_evidence (
          case_id TEXT NOT NULL REFERENCES cases(id), version INTEGER NOT NULL,
          fingerprint TEXT NOT NULL, event TEXT NOT NULL, actor_user_id TEXT NOT NULL,
          captured_at TEXT NOT NULL, record TEXT NOT NULL,
          PRIMARY KEY (case_id, version)
        );
        CREATE TABLE IF NOT EXISTS case_signoffs (
          case_id TEXT NOT NULL, evidence_version INTEGER NOT NULL,
          actor_user_id TEXT NOT NULL, signed_at TEXT NOT NULL,
          PRIMARY KEY (case_id, evidence_version),
          FOREIGN KEY (case_id, evidence_version) REFERENCES case_evidence(case_id, version)
        );
        CREATE INDEX IF NOT EXISTS case_evidence_reconciliation
          ON case_evidence(json_extract(record, '$.reconciliation_id'));
        CREATE TABLE IF NOT EXISTS case_agent_runs (
          id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id),
          evidence_version INTEGER NOT NULL, observed_hash TEXT NOT NULL,
          started_at INTEGER NOT NULL, result TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS case_agent_latest ON case_agent_runs (case_id, started_at DESC);
        CREATE TABLE IF NOT EXISTS case_agent_waits (
          case_id TEXT PRIMARY KEY REFERENCES cases(id), due_at INTEGER NOT NULL, wake_reply_id TEXT
        );
      `);
      for (const install of installers) install(connection);
    } catch (err) {
      connection.close();
      throw err;
    }
    db = connection;
    return db;
  }

  function transaction(run) {
    const connection = store();
    connection.exec('BEGIN IMMEDIATE');
    try {
      const result = run(connection);
      connection.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        connection.exec('ROLLBACK');
      } catch { /* ignore */ }
      throw error;
    }
  }

  return {
    database,
    hasDatabase: () => Boolean(db) || existsSync(database),
    store,
    transaction,
    reset() {
      if (!db && !existsSync(database)) return;
      transaction(connection => {
        for (const table of [
          'case_events', 'case_outbox', 'outreach_contact_versions', 'case_outreach',
          'case_agent_runs', 'case_agent_waits', 'case_signoffs', 'case_evidence',
          'close_handoffs', 'close_packs', 'close_gstr3b_checks', 'client_intake_requests', 'close_assignments',
          'firm_memory_versions', 'cases', 'close_periods',
        ]) {
          connection.exec(`DELETE FROM ${table}`);
        }
      });
    },
    close() {
      if (db) {
        db.close();
        db = null;
      }
    },
  };
}

module.exports = { openCaseStore };
