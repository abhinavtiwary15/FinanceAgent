const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { copyFile, lstat, mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

const layout = [
  ['local-cases/cases.sqlite', 'DECISIONFORGE_CASE_DIR'],
  ['local-imports/imports.sqlite', 'DECISIONFORGE_IMPORT_DIR'],
  ['local-reviews/reviews.sqlite', 'DECISIONFORGE_REVIEW_DIR'],
  ['client_registry.json'],
  ['office-identity.sqlite'],
];
const format = 1;

async function fileInfo(filename) {
  const stat = await lstat(filename).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (stat && !stat.isFile()) throw new Error('Local-state entries must be regular files.');
  return stat;
}

async function checksum(filename) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(filename)) digest.update(chunk);
  return digest.digest('hex');
}

function verifyDatabase(database) {
  const problems = database.prepare('PRAGMA integrity_check').all();
  if (problems.length !== 1 || problems[0].integrity_check !== 'ok' ||
      database.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite integrity verification failed.');
}

async function snapshotDatabase(source, target) {
  const live = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(live, target);
  } finally {
    live.close();
  }
  const copy = new DatabaseSync(target, { readOnly: true });
  try { verifyDatabase(copy); } finally { copy.close(); }
}

async function backupLocalState(destination, env = process.env, now = new Date()) {
  const out = path.resolve(destination);
  const root = path.resolve(env.DECISIONFORGE_DATA_DIR || path.join(__dirname, '..', 'data'));
  const sources = layout.map(([relative, override]) => ({ relative,
    source: override && env[override] ? path.resolve(env[override], path.basename(relative)) : path.resolve(root, relative),
  }));
  const manifest = { format, created_at: now.toISOString(), files: [] };
  await mkdir(out, { mode: 0o700 });
  for (const { relative, source } of sources) {
    if (!await fileInfo(source)) continue;
    const target = path.join(out, relative);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    if (relative.endsWith('.sqlite')) await snapshotDatabase(source, target);
    else {
      JSON.parse(await readFile(source, 'utf8'));
      await copyFile(source, target);
    }
    manifest.files.push({ path: relative, sha256: await checksum(target) });
  }
  if (!manifest.files.length) throw new Error('No local FinAgent state was found.');
  await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return manifest;
}

function holdRecoveredActions(db, now) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
  db.exec('BEGIN IMMEDIATE');
  try {
    if (tables.has('case_outbox')) db.prepare(`UPDATE case_outbox SET state = 'needs_review', finished_at = ?,
      reason = 'restored_snapshot' WHERE state IN ('queued', 'sending')`).run(now);
    if (tables.has('case_outreach')) db.prepare('UPDATE case_outreach SET next_poll_at = NULL').run();
    if (tables.has('client_intake_requests')) db.prepare(`UPDATE client_intake_requests
      SET revoked_at = ?, revoked_by = 'system:restore' WHERE revoked_at IS NULL`).run(now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function restoreLocalState(backupDirectory, destination, now = new Date()) {
  const root = path.resolve(backupDirectory);
  const out = path.resolve(destination);
  const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  const paths = new Set(layout.map(([relative]) => relative));
  if (manifest.format !== format || !Array.isArray(manifest.files) || !manifest.files.length ||
      manifest.files.some(entry => !paths.delete(entry.path) || !/^[a-f0-9]{64}$/.test(entry.sha256))) {
    throw new Error('Unsupported or invalid backup manifest.');
  }
  for (const entry of manifest.files) {
    const source = path.join(root, entry.path);
    if (!await fileInfo(source) || await checksum(source) !== entry.sha256) throw new Error('Backup checksum verification failed.');
  }
  await mkdir(out, { mode: 0o700 });
  for (const entry of manifest.files) {
    const target = path.join(out, entry.path);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(path.join(root, entry.path), target);
    if (await checksum(target) !== entry.sha256) throw new Error('Backup changed during restore.');
    if (entry.path.endsWith('.sqlite')) {
      const db = new DatabaseSync(target);
      try {
        verifyDatabase(db);
        if (entry.path === 'local-cases/cases.sqlite') {
          holdRecoveredActions(db, now.valueOf());
          verifyDatabase(db);
        }
        if (entry.path === 'office-identity.sqlite') {
          db.exec('UPDATE office_users SET token_sha256 = NULL');
          for (const table of ['office_devices', 'office_device_invites']) {
            if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) {
              db.exec('DELETE FROM ' + table);
            }
          }
          verifyDatabase(db);
        }
      } finally { db.close(); }
    } else JSON.parse(await readFile(target, 'utf8'));
  }
  await writeFile(path.join(out, 'restored-from.json'), JSON.stringify({
    format, restored_at: now.toISOString(), backup_created_at: manifest.created_at, files: manifest.files,
  }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return manifest;
}

if (require.main === module) {
  const [action, first, second, ...extra] = process.argv.slice(2);
  let operation;
  if (action === 'backup' && first && !second) operation = backupLocalState(first);
  if (action === 'restore' && first && second && !extra.length) operation = restoreLocalState(first, second);
  if (!operation) {
    console.error('Usage: node scripts/local-state.cjs backup <new-directory> | restore <backup-directory> <new-data-directory>');
    process.exitCode = 2;
  } else operation.then(result => {
    console.log(`${action} verified ${result.files.length} local state files.`);
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { backupLocalState, restoreLocalState, localStateFiles: Object.freeze(layout.map(([name]) => name)) };
