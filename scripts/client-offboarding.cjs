const { constants } = require('node:fs');
const { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { restoreLocalState } = require('./local-state.cjs');
const { GSTIN } = require('../server/middleware/read-cache');
const { knownCaseEventTrigger } = require('../server/services/case-events');

const clientScope = 'tenant = ? AND client_gstin = ?';
const importScope = 'tenant = ? AND client = ?';
const caseMembers = 'case_id IN (SELECT id FROM cases WHERE ' + clientScope + ')';
const closeMembers = 'period_id IN (SELECT id FROM close_periods WHERE ' + clientScope + ')';
const importMembers = 'import_id IN (SELECT id FROM imports WHERE ' + importScope + ')';

// Children precede parents so foreign-key checks stay enabled throughout the deletion.
const deletionOrder = {
  'local-cases/cases.sqlite': [
    ['outreach_contact_versions', caseMembers], ['case_outbox', caseMembers], ['case_outreach', caseMembers],
    ['case_agent_waits', caseMembers], ['case_agent_runs', caseMembers], ['case_signoffs', caseMembers], ['case_evidence', caseMembers],
    ['case_events', caseMembers],
    ['close_handoffs', caseMembers + ' OR ' + closeMembers, 2],
    ['close_packs', closeMembers], ['close_gstr3b_checks', closeMembers], ['client_intake_requests', closeMembers], ['close_assignments', closeMembers],
    ['firm_memory_versions', clientScope], ['cases', clientScope], ['close_periods', clientScope],
  ],
  'local-imports/imports.sqlite': [
    ['import_source_documents', importMembers],
    ['reconciliation_results', importMembers], ['intake_receipts', importMembers], ['intake_documents', importScope],
    ['mapping_approvals', importScope], ['mappings', importScope], ['imports', importScope],
  ],
  'local-reviews/reviews.sqlite': [['reviews', clientScope]],
};

function readSchema(db, relative) {
  const tables = new Set(db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'`)
    .all().map(row => row.name));
  const known = new Set(deletionOrder[relative].map(([table]) => table));
  const triggers = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'").all();
  if ([...tables].some(table => !known.has(table)) ||
      triggers.some(trigger => relative !== 'local-cases/cases.sqlite' || !knownCaseEventTrigger(trigger))) {
    throw new Error('Unknown local database schema. Review the offboarding rules for this version.');
  }
  return tables;
}

function checkIntegrity(db) {
  const result = db.prepare('PRAGMA integrity_check').all();
  if (result.length !== 1 || result[0].integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Offboarding database integrity check failed.');
  }
}

function applyDatabase(filename, relative, tenant, gstin, counts) {
  const db = new DatabaseSync(filename);
  try {
    const tables = readSchema(db, relative);
    db.exec('PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
    try {
      for (const [table, condition, repeats = 1] of deletionOrder[relative]) {
        if (!tables.has(table)) continue;
        const args = Array.from({ length: repeats }, () => [tenant, gstin]).flat();
        counts[table] = db.prepare(`DELETE FROM ${table} WHERE ${condition}`).run(...args).changes;
        if (db.prepare(`SELECT 1 FROM ${table} WHERE ${condition} LIMIT 1`).get(...args)) {
          throw new Error('Offboarding verification found remaining records.');
        }
      }
      checkIntegrity(db);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    db.exec('PRAGMA journal_mode = DELETE; VACUUM');
    checkIntegrity(db);
  } finally {
    db.close();
  }
}

function registryShared(staging, manifest, tenant, gstin) {
  const candidates = {
    'local-cases/cases.sqlite': [['cases', 'client_gstin'], ['close_periods', 'client_gstin'], ['firm_memory_versions', 'client_gstin']],
    'local-imports/imports.sqlite': [['imports', 'client'], ['mappings', 'client'], ['mapping_approvals', 'client']],
    'local-reviews/reviews.sqlite': [['reviews', 'client_gstin']],
  };
  return manifest.files.some(({ path: relative }) => {
    if (!candidates[relative]) return false;
    const db = new DatabaseSync(path.join(staging, relative), { readOnly: true });
    try {
      const tables = readSchema(db, relative);
      return candidates[relative].some(([table, column]) => tables.has(table) && db.prepare(
        `SELECT 1 FROM ${table} WHERE tenant <> ? AND ${column} = ? LIMIT 1`).get(tenant, gstin));
    } finally { db.close(); }
  });
}

function removeOfficeClient(file, tenant, gstin) {
  const db = new DatabaseSync(file);
  try {
    return db.prepare(`UPDATE office_users SET clients = (
      SELECT json_group_array(value) FROM json_each(office_users.clients) WHERE value <> ?
    ) WHERE tenant = ? AND EXISTS (SELECT 1 FROM json_each(office_users.clients) WHERE value = ?)`)
      .run(gstin, tenant, gstin).changes;
  } finally { db.close(); }
}

async function offboardClient(archive, destination, tenant, gstin) {
  if (typeof tenant !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(tenant) || typeof gstin !== 'string' || !GSTIN.test(gstin)) {
    throw new Error('Provide an exact firm ID and an uppercase client GSTIN.');
  }
  const out = path.resolve(destination);
  const parent = path.dirname(out);
  const scratch = await mkdtemp(path.join(parent, '.decisionforge-offboard-'));
  if (path.dirname(path.resolve(scratch)) !== parent || !path.basename(scratch).startsWith('.decisionforge-offboard-')) {
    throw new Error('Could not establish the temporary offboarding directory scope.');
  }
  const staging = path.join(scratch, 'state');
  try {
    const manifest = await restoreLocalState(archive, staging);
    const retainedSharedRegistry = registryShared(staging, manifest, tenant, gstin);
    const counts = {};
    const registry = 'client_registry.json';
    for (const { path: relative } of manifest.files) {
      const file = path.join(staging, relative);
      if (relative === registry) {
        const original = JSON.parse(await readFile(file, 'utf8'));
        if (!Array.isArray(original)) throw new Error('Unexpected client registry format.');
        const observedScope = Object.values(counts).some(Boolean);
        const kept = original.filter(entry => entry.client_gstin !== gstin ||
          (entry.tenant ? entry.tenant !== tenant : retainedSharedRegistry || !observedScope));
        counts.client_registry = original.length - kept.length;
        await writeFile(file, JSON.stringify(kept, null, 2) + '\n');
      } else if (relative === 'office-identity.sqlite') {
        counts.office_client_assignments = removeOfficeClient(file, tenant, gstin);
      } else applyDatabase(file, relative, tenant, gstin, counts);
    }
    if (!Object.values(counts).some(Boolean)) throw new Error('No matching local records were found.');
    await mkdir(out, { mode: 0o700 });
    for (const { path: relative } of manifest.files) {
      const target = path.join(out, relative);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await copyFile(path.join(staging, relative), target, constants.COPYFILE_EXCL);
    }
    const receipt = { created_at: new Date().toISOString(), backup_created_at: manifest.created_at,
      tenant, client_gstin: gstin, removed: counts, retained_shared_registry: retainedSharedRegistry };
    await writeFile(path.join(out, 'client-offboarding.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return receipt;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const [archive, out, tenant, client, ...extra] = process.argv.slice(2);
  if (!archive || !out || !tenant || !client || extra.length) {
    console.error('Usage: node scripts/client-offboarding.cjs <verified-backup> <new-data-directory> <firm-id> <client-gstin>');
    process.exitCode = 2;
  } else offboardClient(archive, out, tenant, client).then(receipt => {
    console.log(JSON.stringify({ removed: receipt.removed, retained_shared_registry: receipt.retained_shared_registry }));
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { offboardClient };
