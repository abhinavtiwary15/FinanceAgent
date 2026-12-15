const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { backupLocalState, restoreLocalState } = require('../../scripts/local-state.cjs');
const { openImportStore } = require('../../server/stores/import-store');
const { offboardClient } = require('../../scripts/client-offboarding.cjs');
const { openCaseStore } = require('../../server/stores/case-store');
const { installGstr3bChecks } = require('../../server/services/gstr3b-check');
const { officeDatabasePath, provisionOfficeUser, manageOfficeUser, createOfficeAuthProvider } =
  require('../../server/auth/providers/office');

test('local recovery preserves WAL evidence, verifies copies, and prevents replay of old approvals and links', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-restore-drill-'));
  const source = path.join(temp, 'source');
  const caseDir = path.join(temp, 'custom-cases');
  await fs.mkdir(source);
  await fs.mkdir(caseDir);
  const db = new DatabaseSync(path.join(caseDir, 'cases.sqlite'));
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE close_packs (version INTEGER NOT NULL, signer TEXT NOT NULL);
      CREATE TABLE case_outbox (state TEXT NOT NULL, finished_at INTEGER, reason TEXT);
      CREATE TABLE case_outreach (next_poll_at INTEGER);
      CREATE TABLE client_intake_requests (revoked_at INTEGER, revoked_by TEXT);
      INSERT INTO close_packs VALUES (2, 'fixture-partner');
      INSERT INTO case_outbox(state) VALUES ('sent'), ('sending'), ('queued');
      INSERT INTO case_outreach VALUES (3);
      INSERT INTO client_intake_requests DEFAULT VALUES;
    `);
    assert.ok((await fs.stat(path.join(caseDir, 'cases.sqlite-wal'))).size > 0);
    const imports = openImportStore(path.join(source, 'local-imports'), 'drill');
    const input = imports.stage('29AAAAA0000A1Z5', 'pr', {}, 'fixture-schema');
    imports.close();
    await fs.writeFile(path.join(source, 'client_registry.json'), '[{"client":"fixture"}]');
    await fs.writeFile(path.join(source, '.env'), 'SECRET=synthetic-fixture');
    const archive = path.join(temp, 'private-backup');
    const manifest = await backupLocalState(archive, {
      DECISIONFORGE_DATA_DIR: source, DECISIONFORGE_CASE_DIR: caseDir,
    });
    assert.deepEqual(manifest.files.map(entry => entry.path), ['local-cases/cases.sqlite', 'local-imports/imports.sqlite', 'client_registry.json']);
    await assert.rejects(fs.stat(path.join(archive, '.env')), { code: 'ENOENT' });
    const restored = path.join(temp, 'restored');
    await restoreLocalState(archive, restored, new Date('2026-12-05T00:00:00Z'));
    await assert.rejects(restoreLocalState(archive, restored), { code: 'EEXIST' });
    const recovered = new DatabaseSync(path.join(restored, 'local-cases', 'cases.sqlite'), { readOnly: true });
    try {
      assert.equal(recovered.prepare('SELECT signer FROM close_packs').get().signer, 'fixture-partner');
      assert.deepEqual(recovered.prepare('SELECT state FROM case_outbox ORDER BY rowid').all().map(row => row.state),
        ['sent', 'needs_review', 'needs_review']);
      assert.equal(recovered.prepare('SELECT revoked_by FROM client_intake_requests').get().revoked_by, 'system:restore');
      assert.equal(recovered.prepare('SELECT next_poll_at FROM case_outreach').get().next_poll_at, null);
    } finally { recovered.close(); }
    const restoredImports = openImportStore(path.join(restored, 'local-imports'), 'drill');
    try {
      assert.equal(restoredImports.get(input.client, input.id).status, 'staged');
    } finally { restoredImports.close(); }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM case_outbox WHERE state = ?').get('queued').n, 1);
    await fs.appendFile(path.join(archive, 'client_registry.json'), 'changed');
    const rejected = path.join(temp, 'rejected-restore');
    await assert.rejects(restoreLocalState(archive, rejected), /checksum verification/);
    await assert.rejects(fs.stat(rejected), { code: 'ENOENT' });
    console.log('Restore drill: WAL evidence recovered | outgoing actions held | links revoked | corrupt backup rejected');
  } finally { db.close(); }
});

test('staged intake retention clears the document, preserves its receipt and respects firm scope', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-intake-retention-'));
  const store = openImportStore(dir, 'firmA', 1);
  const other = openImportStore(dir, 'firmB', 1);
  const request = { id: 'fixture-a', client: '29AAAAA0000A1Z5', period: '2026-03' };
  const data = { source_document_hash: 'fixture-document-hash', rows: [['sample']] };
  const original = { sha256: 'a'.repeat(64), extension: '.csv', body: Buffer.from('Synthetic original') };
  try {
    const received = store.receiveIntake(request, 'pr', data, 'fixture-schema', original);
    const committed = store.receiveIntake({ ...request, id: 'fixture-b' }, 'gstr2b', data, null, original);
    store.commit(request.client, committed.id, [], { filing_period: request.period }, false);
    const second = other.receiveIntake({ ...request, id: 'fixture-c' }, 'pr', data, 'fixture-schema', original);
    assert.equal(store.prune(received.created_at + 86400000 - 1), 0);
    assert.equal(store.prune(received.created_at + 86400000), 1);
    const expired = store.get(request.client, received.id);
    assert.equal(expired.status, 'expired');
    assert.equal(expired.staged_json, null);
    assert.equal(store.intakeReceipts(request)[0].status, 'expired');
    assert.equal(store.get(request.client, committed.id).status, 'awaiting_counterpart');
    assert.equal(other.get(request.client, second.id).status, 'staged');
    const raw = new DatabaseSync(path.join(dir, 'imports.sqlite'), { readOnly: true });
    try {
      const source = raw.prepare('SELECT import_id FROM import_source_documents WHERE import_id = ?');
      assert.equal(source.get(expired.id), undefined);
      assert.equal(source.get(committed.id).import_id, committed.id);
      assert.equal(source.get(second.id).import_id, second.id);
    } finally { raw.close(); }
    const replacement = store.receiveIntake({ ...request, id: 'fixture-d' }, 'pr', data, 'fixture-schema');
    assert.notEqual(replacement.id, expired.id);
    console.log('Intake retention: expired file cleared | receipt kept | committed inputs and other firm preserved');
  } finally { store.close(); other.close(); }
});

test('client offboarding removes retained source bytes and office assignments without affecting other clients', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'df-source-offboard-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'office');
  const imports = path.join(source, 'local-imports');
  const tenant = 'sample-office';
  const removed = '29AAAAA0000A1Z5';
  const retained = '27AAAAA0000A1Z5';
  const original = { sha256: 'a'.repeat(64), extension: '.csv', body: Buffer.from('Synthetic original') };
  const store = openImportStore(imports, tenant);
  const first = store.stage(removed, 'pr', { source_document_hash: original.sha256 }, 'fixture', original);
  const second = store.stage(retained, 'pr', { source_document_hash: original.sha256 }, 'fixture', original);
  store.commit(removed, first.id, [], { filing_period: '2026-03' }, false);
  store.commit(retained, second.id, [], { filing_period: '2026-03' }, false);
  store.close();
  provisionOfficeUser(officeDatabasePath(source), {
    tenant, userId: 'reviewer', role: 'ca', admin: true, clients: [removed, retained],
  });
  const cases = openCaseStore({ dataDir: source, installers: [installGstr3bChecks] });
  cases.transaction(db => {
    for (const client of [removed, retained]) {
      db.prepare('INSERT INTO close_periods VALUES (?, ?, ?, ?, ?)').run(client, tenant, client, '2026-03', '2026-04-01');
      db.prepare('INSERT INTO close_gstr3b_checks VALUES (?, ?, ?)').run(client, 1, '{}');
    }
  });
  cases.close();
  const archive = path.join(root, 'archive');
  const recovered = path.join(root, 'recovered');
  await backupLocalState(archive, { DECISIONFORGE_DATA_DIR: source });
  const receipt = await offboardClient(archive, recovered, tenant, removed);
  assert.equal(receipt.removed.import_source_documents, 1);
  assert.equal(receipt.removed.office_client_assignments, 1);
  assert.equal(receipt.removed.close_gstr3b_checks, 1);
  const remainingCases = openCaseStore({ dataDir: recovered });
  try {
    assert.deepEqual(remainingCases.store().prepare('SELECT period_id FROM close_gstr3b_checks').all().map(row => row.period_id), [retained]);
  } finally { remainingCases.close(); }
  const remaining = openImportStore(path.join(recovered, 'local-imports'), tenant);
  try {
    assert.equal(remaining.sourceDocument(removed, first.id), undefined);
    assert.deepEqual(Buffer.from(remaining.sourceDocument(retained, second.id).original_bytes), original.body);
  } finally { remaining.close(); }
  const officeDatabase = officeDatabasePath(recovered);
  const key = manageOfficeUser(officeDatabase, 'reviewer', 'rotate');
  const { user } = createOfficeAuthProvider({ officeDatabase, officeTenant: tenant })
    .authenticate({ get: () => 'Bearer ' + key });
  assert.deepEqual(user.clients, [retained]);
});
