const { BigQuery } = require('@google-cloud/bigquery');
const { token, user, authenticated, demoClients } = require('../access-fixtures.cjs');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const client = '29BBBBB1111B2Z6';
const otherClient = '27AAAAA0000A1Z5';
const vendor = '07AAAAA0000A1Z5';
const csv = 'Invoice,Vendor,Taxable,Date,ITC\nINV-1,' + vendor + ',1000,2026-03-10,180';
const mapping = { invoice_number: 'Invoice', vendor_gstin: 'Vendor', taxable_value: 'Taxable',
  invoice_date: 'Date', total_itc_claimed: 'ITC' };
const b2b = { gstin: client, fp: '032026', b2b: [{ ctin: vendor, inv: [
  { inum: 'INV-1', idt: '2026-03-10', txval: 1000, itc_available: 180 },
] }] };

async function start(directory, { hosted = false, tenant = 'test-tenant', intake = false } = {}) {
  const child = spawn(process.execPath, ['-e', `
    const app = require('./api/index.js');
    const server = app.listen(0, '127.0.0.1', () => console.log('LISTEN ' + server.address().port));
  `], { env: { ...process.env, VERCEL: hosted ? '1' : '', DEMO_MODE: 'false',
    ACCESS_USERS_JSON: JSON.stringify([intake ? { ...user(token, tenant, [client, otherClient]), user_id: 'partner', case_role: 'ca' }
      : user(token, tenant, [client, otherClient])]),
    DECISIONFORGE_IMPORT_DIR: directory, DECISIONFORGE_CASE_DIR: directory,
    DECISIONFORGE_INTAKE_ORIGIN: intake ? 'http://localhost:3000' : '', // portability-fixture: Allowed origin is a CORS assertion fixture; the test server uses an ephemeral port.
    DECISIONFORGE_TENANT: tenant, BIGQUERY_CREDENTIALS: 'disabled-for-test' },
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', data => { errors += data; });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Fixture startup timed out: ' + errors)); }, 8000);
    child.on('exit', () => { clearTimeout(timer); reject(new Error('Fixture exited: ' + errors)); });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    let stdout = '';
    child.stdout.on('data', data => {
      stdout += data;
      const matched = /LISTEN (\d+)/.exec(stdout);
      if (matched) { clearTimeout(timer); resolve(matched[1]); }
    });
  });
  return {
    async intake(url, key, options = {}) {
      const response = await fetch('http://127.0.0.1:' + port + '/api' + url, {
        ...options, headers: { ...options.headers, Authorization: 'Intake ' + key },
      });
      return { status: response.status, body: await response.json() };
    },
    async request(url, options) {
      const response = await fetch('http://127.0.0.1:' + port + '/api' + url, authenticated(options));
      return { status: response.status, body: await response.json() };
    },
    raw(url, options) {
      return fetch('http://127.0.0.1:' + port + '/api' + url, authenticated(options));
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    },
  };
}

test('client upload link isolates document kinds, verifies a GSTR-2B, deduplicates and hands files to staff', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-intake-test-'));
  const server = await start(directory, { intake: true });
  try {
    const period = await server.request('/close-periods', json({ client_gstin: client, filing_period: '2026-03',
      owner_user_id: 'partner', reviewer_user_id: 'partner', due_date: '2026-04-17', expected_revision: 0 }));
    assert.equal(period.status, 201, JSON.stringify(period.body));
    const requests = '/close-periods/' + period.body.id + '/intake-requests';
    async function issue(kinds) {
      const response = await server.request(requests, json({ kinds }));
      assert.equal(response.status, 201);
      return { ...response.body, key: new URL(response.body.url).hash.split('/').at(-1) };
    }
    async function submit(link, kind, content) {
      const body = new FormData();
      const register = kind === 'pr';
      body.append('file', new Blob([register ? content : JSON.stringify(content)],
        { type: register ? 'text/csv' : 'application/json' }), register ? 'fixture.csv' : 'fixture.json');
      return server.intake('/client-intake/' + kind + '?client_gstin=' + otherClient, link.key, { method: 'POST', body });
    }
    const statementLink = await issue(['gstr2b']);
    assert.equal((await server.intake('/clients', statementLink.key)).status, 401);
    assert.equal((await submit(statementLink, 'pr', csv)).status, 404);
    assert.equal((await submit(statementLink, 'gstr2b', { ...b2b, gstin: otherClient })).status, 422);
    assert.equal((await submit(statementLink, 'gstr2b', { ...b2b, fp: '042026' })).status, 422);
    const statement = await submit(statementLink, 'gstr2b', b2b);
    assert.equal(statement.status, 202, JSON.stringify(statement.body));
    const secondLink = await issue(['gstr2b']);
    assert.equal((await submit(secondLink, 'gstr2b', b2b)).body.import_id, statement.body.import_id);
    const registerLink = await issue(['pr']);
    const register = await submit(registerLink, 'pr', csv);
    assert.equal(register.status, 202);
    assert.equal((await submit(registerLink, 'pr', csv)).body.import_id, register.body.import_id);
    assert.equal((await submit(registerLink, 'pr', csv.replace('INV-1', 'INV-2'))).status, 409);
    assert.equal((await status(server, register.body.import_id)).body.filing_period, '2026-03');
    const mappingRequest = { client_gstin: client, import_id: register.body.import_id, mapping, expected_revision: 0 };
    assert.equal((await server.request('/purchase-register/save-mapping', json(mappingRequest))).body.revision, 1);
    assert.equal((await server.request('/purchase-register/save-mapping', json(mappingRequest))).status, 409);
    const similar = await upload(server, 'other-register.csv', 'text/csv', csv.replace('INV-1', 'INV-9'));
    assert.deepEqual(similar.body.mappingApproval, { revision: 1, approved_by: 'partner' });
    assert.equal((await status(server, register.body.import_id, otherClient)).status, 404);
    const periods = await server.request(requests);
    assert.equal(periods.body.data[0].receipts[0].import_id, register.body.import_id);
    assert.equal(JSON.stringify(periods.body).includes(registerLink.key), false);
    assert.equal((await server.request(requests + '/' + registerLink.id + '/revoke', json({}))).status, 200);
    assert.equal((await server.intake('/client-intake', registerLink.key)).status, 404);
    assert.equal((await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: register.body.import_id,
      mapping, filing_period: '2026-04' }))).status, 422);
    const pr = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: register.body.import_id, mapping }));
    assert.equal(pr.body.status, 'awaiting_counterpart');
    assert.deepEqual(pr.body.mapping_approval, { revision: 1, approved_by: 'partner', source_import_id: register.body.import_id });
    await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: statement.body.import_id }));
    const result = await waitForResult(server, statement.body.import_id);
    assert.equal(result.status, 'completed');
    assert.equal(result.reconciliation.clean_matches, 1);
    console.log('Scoped uploads: wrong recipient and month rejected | duplicate receipt reused | revoked link denied | real reconciliation clean matches:', result.reconciliation.clean_matches);
  } finally {
    await server.stop();
  }
});

function json(body) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function upload(server, filename, type, content, kind = 'purchase-register', scope = client) {
  const body = new FormData();
  body.append('file', new Blob([content], { type }), filename);
  return server.request(`/${kind}/upload?client_gstin=${scope}`, { method: 'POST', body });
}

function status(server, id, scope = client) {
  return server.request(`/imports/${id}?client_gstin=${scope}`);
}

async function waitForResult(server, id) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const { body } = await status(server, id);
    if (['completed', 'failed'].includes(body.status)) return body;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Reconciliation did not complete.');
}

test('Tally XML stages verified ledger amounts and reconciles against GSTR-2B with persistent voucher identity',
  { timeout: 30000 }, async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-tally-e2e-'));
    let server = await start(directory, { intake: true });
    try {
      const xml = await fs.readFile(path.join(__dirname, '../fixtures/tally-purchase-register.xml'), 'utf8');
      assert.equal((await upload(server, 'register.xml', 'application/xml', xml, 'purchase-register', otherClient)).status, 422);
      assert.equal((await upload(server, 'register.xml', 'application/xml', '%PDF-1.0')).status, 415);
      const stage = () => upload(server, 'register.xml', 'application/xml', xml);
      const staged = await stage();
      assert.equal(staged.status, 201, JSON.stringify(staged.body));
      assert.equal(staged.body.filing_period, '2026-03');
      assert.equal(staged.body.tally_source.skipped, 1);
      const digest = createHash('sha256').update(xml).digest('hex');
      assert.equal(staged.body.source_document.sha256, digest);
      const original = '/imports/' + staged.body.import_id + '/source?client_gstin=';
      assert.equal((await server.raw(original + client)).status, 404);
      assert.deepEqual(staged.body.tally_source.totals,
        { taxable_value: '1000.00', cgst: '0.00', sgst: '0.00', igst: '180.00' });
      const commit = (id, period) => server.request('/purchase-register/ingest', json({
        client_gstin: client, import_id: id, filing_period: period,
      }));
      assert.equal((await commit(staged.body.import_id, '2026-04')).status, 422);
      assert.equal((await commit(staged.body.import_id, '2026-03')).body.status, 'awaiting_counterpart');
      assert.equal((await server.raw(original + otherClient)).status, 404);
      const stored = await server.raw(original + client);
      assert.equal(stored.status, 200);
      assert.equal(stored.headers.get('x-source-sha256'), digest);
      assert.equal(stored.headers.get('content-type'), 'application/octet-stream');
      assert.match(stored.headers.get('content-disposition'), /^attachment;.*\.xml/);
      assert.deepEqual(Buffer.from(await stored.arrayBuffer()), Buffer.from(xml));
      const statement = await upload(server, 'statement.json', 'application/json', JSON.stringify(b2b), 'gstr2b');
      assert.equal(statement.status, 201);
      assert.equal((await commit(statement.body.import_id, '2026-03')).status, 202);
      assert.equal((await waitForResult(server, statement.body.import_id)).status, 'completed');
      const result = id => server.request('/imports/' + id + '/results?client_gstin=' + client);
      const first = (await result(statement.body.import_id)).body.data.find(row => row.invoice_number === 'INV-1');
      assert.equal(first.mismatch_type, 'CLEAN_MATCH');
      assert.equal(first.invoice_id, 'tally:26cc5321-772c-43f1-9bdc-a52dd80d18ad-0000003f');
      const second = await upload(server, 'reexport.xml', 'application/xml', xml.replace('INTERNAL-42', 'INTERNAL-99'));
      assert.equal(second.status, 201);
      assert.equal((await commit(second.body.import_id, '2026-03')).status, 202);
      const receipt = await waitForResult(server, second.body.import_id);
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.summary.skipped, 1);
      assert.equal(receipt.issues[0].row, 2);
      const reexported = (await result(second.body.import_id)).body.data.find(row => row.invoice_number === 'INV-1');
      assert.equal(reexported.reconciliation_id, first.reconciliation_id);
      await server.stop();
      const db = new DatabaseSync(path.join(directory, 'imports.sqlite'));
      try {
        db.prepare('UPDATE import_source_documents SET original_bytes = ? WHERE import_id = ?')
          .run(Buffer.from('Controlled corruption for integrity regression'), staged.body.import_id);
      } finally { db.close(); }
      server = await start(directory, { intake: true });
      const rejected = await server.request(original + client);
      assert.equal(rejected.status, 409);
      assert.match(rejected.body.error, /integrity check/);
    } finally {
      await server.stop();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

test('C01 C04 staged import, scoped atomic mapping, committed rows and results survive process restart', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-import-e2e-'));
  let server = await start(directory);
  try {
    const staged = await upload(server, 'register.csv', 'text/csv', csv);
    const id = staged.body.import_id;
    assert.equal(staged.status, 201);
    assert.equal(staged.body.status, 'staged');
    assert.equal(staged.body.committed_at, null);
    assert.equal(staged.body.mappingValid, false);
    assert.equal((await status(server, id, otherClient)).status, 404);
    const scope = { client_gstin: client, import_id: id, mapping };
    assert.equal((await server.request('/purchase-register/save-mapping', json(scope))).status, 200);
    console.log('Stage:', staged.status, staged.body.status, 'wrong client:', (await status(server, id, otherClient)).status);
    await server.stop();
    server = await start(directory, { tenant: 'another-tenant' });
    assert.equal((await status(server, id)).status, 404);
    await server.stop();
    server = await start(directory);

    const resumed = await status(server, id);
    assert.equal(resumed.body.status, 'staged');
    assert.equal(resumed.body.mappingValid, true);
    assert.deepEqual(resumed.body.savedMapping, mapping);
    const stale = await upload(server, 'new.csv', 'text/csv', csv.replace('Taxable', 'Taxable Amount'));
    assert.equal(stale.body.mappingValid, false);
    const invalid = await server.request('/purchase-register/save-mapping', json({ ...scope, import_id: stale.body.import_id }));
    assert.equal(invalid.status, 400);
    assert.equal((await status(server, id)).body.mappingValid, true);
    console.log('Mapping after restart:', resumed.body.mappingValid, 'renamed header:', stale.body.mappingValid, 'invalid upsert:', invalid.status);
    const committed = await server.request('/purchase-register/ingest', json(scope));
    assert.equal(committed.status, 202);
    assert.equal(committed.body.status, 'awaiting_counterpart');
    assert.equal(committed.body.summary.clean, 1);
    assert.ok(committed.body.committed_at);
    assert.equal((await server.request('/purchase-register/ingest', json(scope))).status, 200);

    await server.stop();
    server = await start(directory);
    assert.equal((await status(server, id)).body.summary.clean, 1);
    const wrong = await upload(server, 'wrong.json', 'application/json', JSON.stringify({ ...b2b, gstin: otherClient }), 'gstr2b');
    assert.equal(wrong.status, 422);
    const statement = await upload(server, 'statement.json', 'application/json', JSON.stringify(b2b), 'gstr2b');
    assert.equal(statement.status, 201);
    const statementId = statement.body.import_id;
    const queued = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: statementId }));
    assert.equal(queued.body.status, 'queued');
    const completed = await waitForResult(server, statementId);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.counterpart_id, id);
    assert.equal(completed.reconciliation.clean_matches, 1);
    await server.stop();
    server = await start(directory);
    const results = await server.request(`/imports/${statementId}/results?client_gstin=${client}`);
    assert.equal(results.status, 200);
    assert.equal(results.body.total, 1);
    assert.equal((await status(server, id)).body.reconciliation_import_id, statementId);
    assert.equal((await status(server, id)).body.status, 'completed');
    assert.equal(results.body.data[0].mismatch_type, 'CLEAN_MATCH');
    console.log('Committed PR:', committed.status, committed.body.status,
      '| 2B:', queued.body.status, '→', completed.status, '| restarted results:', results.status, results.body.data[0].mismatch_type);

    const ledger = await server.request('/reconciliation?source=local&client_gstin=' + client);
    const report = await server.request('/exports?type=summary&source=local&client_gstin=' + client);
    const snapshot = await server.request('/exports?type=ledger&source=local&client_gstin=' + client);
    console.log('Imported locally ledger/report/export:', ledger.status, report.status, snapshot.status);
    assert.equal(ledger.status, 200);
    assert.equal(ledger.body.source, 'imported_locally');
    assert.equal(ledger.body.data[0].invoice_number, 'INV-1');
    assert.equal(report.status, 200);
    assert.equal(report.body.total, 1);
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.body.source, 'imported_locally');
    assert.equal(snapshot.body.data.rows[0].reconciliation_id, ledger.body.data[0].reconciliation_id);
    assert.equal((await server.request('/reconciliation?source=local&client_gstin=' + otherClient)).body.total, 0);

    const detail = await server.request('/reconciliation/detail?reconciliation_id=' + ledger.body.data[0].reconciliation_id);
    console.log('Local detail scored_at:', detail.body.scored_at);
    assert.equal(detail.status, 200);
    assert.ok(Number.isFinite(Date.parse(detail.body.scored_at)));
    assert.equal((await server.request('/reconciliation/detail?reconciliation_id=' + ledger.body.data[0].reconciliation_id)).body.scored_at,
      detail.body.scored_at);

    const declaredMismatch = { ...b2b, totals: { b2b: { itc_available: 181 } } };
    const mismatch = await upload(server, 'mismatch.json', 'application/json', JSON.stringify(declaredMismatch), 'gstr2b');
    assert.equal(mismatch.body.section_summary.sections.B2B.status, 'mismatch');
    const quarantined = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: mismatch.body.import_id }));
    assert.equal(quarantined.body.status, 'quarantined');
    const exceptions = await server.request('/import-exceptions');
    assert.equal(exceptions.status, 200);
    assert.deepEqual(exceptions.body.data.map(row => row.import_id), [mismatch.body.import_id]);
    assert.match(exceptions.body.data[0].first_issue, /totals differ/);
    assert.equal((await server.request('/import-exceptions?offset=-1')).status, 400);
    for (const endpoint of ['/reconciliation', '/exports?type=ledger']) {
      const blocked = await server.request(endpoint + (endpoint.includes('?') ? '&' : '?') + 'source=local&client_gstin=' + client);
      assert.equal(blocked.status, 409);
      assert.equal(blocked.body.code, 'LOCAL_IMPORT_BLOCKED');
    }
    assert.equal((await server.request('/reconciliation/detail?reconciliation_id=' + ledger.body.data[0].reconciliation_id)).status, 503);
    const replacement = await upload(server, 'replacement.json', 'application/json', JSON.stringify(b2b), 'gstr2b');
    await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: replacement.body.import_id }));
    assert.equal((await waitForResult(server, replacement.body.import_id)).status, 'completed');
    assert.equal((await server.request('/reconciliation?source=local&client_gstin=' + client)).body.total, 1);
    console.log('Quarantine queue retained the receipt, blocked stale financial data, and cleared the financial block on replacement.');
  } finally {
    await server.stop();
  }
});

test('E02 upload rejects oversized, invalid extension, MIME, magic and row count and disables hosted imports', { timeout: 20000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-upload-e2e-'));
  let server = await start(directory);
  try {
    const outside = await server.request('/imports/00000000-0000-0000-0000-000000000000?client_gstin=' + client,
      { headers: { Origin: 'https://outside.invalid' } });
    assert.equal(outside.status, 403);
    assert.equal(outside.body.code, 'IMPORTS_LOCAL_ONLY');
    const oversized = await upload(server, 'large.csv', 'text/csv', Buffer.alloc(4 * 1024 * 1024 + 1, 65));
    const wrongExtension = await upload(server, 'wrong.txt', 'text/plain', csv);
    const wrongMime = await upload(server, 'wrong.csv', 'image/png', csv);
    const wrongMagic = await upload(server, 'fake.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv);
    const rowCap = await upload(server, 'rows.csv', 'text/csv', 'A\n' + 'x\n'.repeat(10001));
    assert.deepEqual([oversized.status, wrongExtension.status, wrongMime.status, wrongMagic.status, rowCap.status], [413, 415, 415, 415, 400]);
    console.log('Upload limits:', [oversized.status, wrongExtension.status, wrongMime.status, wrongMagic.status, rowCap.status]);
    await server.stop();
    server = await start(directory, { hosted: true });
    const responses = await Promise.all([
      upload(server, 'register.csv', 'text/csv', csv),
      upload(server, 'statement.json', 'application/json', JSON.stringify(b2b), 'gstr2b'),
      server.request('/purchase-register/ingest', json({})),
      server.request('/purchase-register/save-mapping', json({})),
      status(server, '00000000-0000-0000-0000-000000000000'),
    ]);
    assert.ok(responses.every(({ status, body }) => status === 403 && body.code === 'IMPORTS_DISABLED'));
    console.log('Hosted import gate:', responses.map(({ status, body }) => [status, body.code]));
  } finally {
    await server.stop();
  }
});

test('E02 staged row TTL removes the payload and preserves committed data', async () => {
  const { openImportStore } = require('../../server/stores/import-store');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-import-ttl-'));
  const store = openImportStore(directory, 'ttl');
  try {
    const staged = store.stage(client, 'pr', { headers: ['Invoice'], rows: [['one']] }, 'schema');
    const another = store.stage(client, 'pr', { headers: ['Invoice'], rows: [['two']] }, 'schema');
    store.commit(client, another.id, [{ invoice_number: 'TWO' }], {}, false);
    assert.equal(store.prune(staged.expires_at + 10000), 1);
    assert.equal(store.get(client, staged.id), undefined);
    assert.equal(JSON.parse(store.get(client, another.id).records_json)[0].invoice_number, 'TWO');
    console.log('TTL: 1 staged upload deleted, committed row retained');
  } finally {
    store.close();
  }
});

test('C01 expired job leases resume committed work without stale worker overwrites', async () => {
  const { openImportStore } = require('../../server/stores/import-store');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-job-lease-'));
  const store = openImportStore(directory, 'lease');
  try {
    const register = store.stage(client, 'pr', {}, null);
    store.commit(client, register.id, [{ invoice_number: 'ONE' }], { filing_period: '2026-03' }, false);
    const statement = store.stage(client, 'gstr2b', {}, null);
    store.commit(client, statement.id, [{ invoice_number: 'ONE' }], { filing_period: '2026-03' }, false);
    const now = Date.now();
    const previous = store.claim(now);
    assert.equal(previous.id, statement.id);
    assert.equal(store.claim(now + 1000), null);
    const resumed = store.claim(now + 61000);
    assert.equal(resumed.id, statement.id);
    assert.notEqual(resumed.lease, previous.lease);
    store.finish(previous.id, previous.lease, null, 'stale worker');
    assert.equal(store.get(client, statement.id).status, 'reconciling');
    store.finish(resumed.id, resumed.lease, { rows: [], summary: {} }, null);
    assert.equal(store.get(client, statement.id).status, 'completed');
    console.log('Expired job lease: claimed again, stale worker update ignored');
  } finally {
    store.close();
  }
});

test('E02 abandoned workbook worker files are removed after TTL', async () => {
  const { pruneWorkerFiles } = require('../../server/ingest/import-processing');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'df-worker-ttl-'));
  const stale = await fs.mkdtemp(path.join(root, 'decisionforge-import-'));
  const active = await fs.mkdtemp(path.join(root, 'decisionforge-import-'));
  const now = Date.now();
  await fs.writeFile(path.join(stale, 'input.xlsx'), 'stale fixture');
  await fs.writeFile(path.join(active, 'input.xlsx'), 'active fixture');
  await fs.utimes(stale, new Date(now - 1801000), new Date(now - 1801000));
  await pruneWorkerFiles(root, now);
  await assert.rejects(fs.stat(stale), { code: 'ENOENT' });
  await fs.stat(path.join(active, 'input.xlsx'));
  console.log('Worker TTL: abandoned workbook removed, active workbook retained');
});

test('C01 frontend sends multipart staging and JSON commit bodies', async t => {
  const source = await fs.readFile(path.join(__dirname, '../../src/shared/api.js'), 'utf8');
  const { api } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const posted = t.mock.method(global, 'fetch', async () => new Response(JSON.stringify({ import_id: 'abc' })));
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'register.csv');
  const staged = await api.stageImport('pr', client, form);
  assert.equal(staged.error, null);
  assert.equal(posted.mock.calls[0].arguments[1].body, form);
  const committed = await api.commitImport(client, 'abc', mapping);
  assert.equal(committed.error, null);
  assert.deepEqual(JSON.parse(posted.mock.calls[1].arguments[1].body), { client_gstin: client, import_id: 'abc', mapping });
});

test('N03 missing recipient is quarantined and visible only to the uploading firm', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-recipient-'));
  const server = await start(directory);
  let isolated;
  try {
    const missing = { ...b2b };
    delete missing.gstin;
    const response = await upload(server, 'missing.json', 'application/json', JSON.stringify(missing), 'gstr2b');
    console.log('Unknown recipient stage:', response.status);
    assert.equal(response.status, 201);
    const saved = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: response.body.import_id }));
    assert.equal(saved.status, 202);
    assert.equal(saved.body.status, 'quarantined');
    const flags = await server.request('/data-quality?client_gstin=' + client);
    assert.equal(flags.status, 200);
    assert.equal(flags.body.coverage, 'local_only');
    assert.deepEqual(flags.body.data.map(flag => flag.flag_type), ['UNKNOWN_RECIPIENT']);
    assert.equal(flags.body.data[0].client_gstin, client);
    console.log('Quality scope:', flags.body.coverage, flags.body.data.map(flag => flag.flag_type).join());
    isolated = await start(directory, { tenant: 'other-tenant' });
    const unrelated = await isolated.request('/data-quality?client_gstin=' + client);
    assert.equal(unrelated.status, 200);
    assert.deepEqual(unrelated.body, { data: [], coverage: 'local_only' });
  } finally {
    await Promise.all([server.stop(), isolated?.stop()]);
  }
});

test('F-022 empty or unset BIGQUERY_PROJECT_ID disables BigQuery, serves local data cleanly, and supports graceful shutdown', async t => {
  const { createApp } = require('../../server/app');
  const bqQuery = t.mock.method(BigQuery.prototype, 'query', async () => {
    throw new Error('BigQuery must not be called when BIGQUERY_PROJECT_ID is disabled');
  });

  for (const setting of ['', undefined]) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-bq-disabled-'));
    const prior = {
      BIGQUERY_PROJECT_ID: process.env.BIGQUERY_PROJECT_ID,
      BIGQUERY_CREDENTIALS: process.env.BIGQUERY_CREDENTIALS,
      DEMO_MODE: process.env.DEMO_MODE,
      VERCEL: process.env.VERCEL,
      ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
      DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
      DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
      DECISIONFORGE_IMPORT_DIR: process.env.DECISIONFORGE_IMPORT_DIR,
      DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR,
      DECISIONFORGE_REVIEW_DIR: process.env.DECISIONFORGE_REVIEW_DIR,
    };
    if (setting === undefined) delete process.env.BIGQUERY_PROJECT_ID;
    else process.env.BIGQUERY_PROJECT_ID = setting;
    delete process.env.BIGQUERY_CREDENTIALS;
    process.env.DEMO_MODE = 'false';
    delete process.env.VERCEL;
    process.env.DECISIONFORGE_TENANT = 'local-only-tenant';
    process.env.DECISIONFORGE_DATA_DIR = dir;
    process.env.DECISIONFORGE_IMPORT_DIR = path.join(dir, 'imports');
    process.env.DECISIONFORGE_CASE_DIR = path.join(dir, 'cases');
    process.env.DECISIONFORGE_REVIEW_DIR = path.join(dir, 'reviews');
    const localRegistered = '09LVEJR7606R4ZA';
    process.env.ACCESS_USERS_JSON = JSON.stringify([user(token, 'local-only-tenant', [client, localRegistered])]);

    const app = createApp({ dataDir: dir });
    const listener = app.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = listener.address().port;
    const req = async (route, options = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}/api${route}`, {
        ...options,
        headers: { Authorization: 'Bearer ' + token, ...(options.headers || {}) },
      });
      return { status: response.status, body: await response.json() };
    };
    const sendCsv = async () => {
      const form = new FormData();
      form.append('file', new Blob([csv], { type: 'text/csv' }), 'register.csv');
      const staged = await req('/purchase-register/upload?client_gstin=' + client, { method: 'POST', body: form });
      assert.equal(staged.status, 201);
      return req('/purchase-register/ingest', json({ client_gstin: client, import_id: staged.body.import_id, mapping }));
    };
    const sendGstr2b = async () => {
      const form = new FormData();
      form.append('file', new Blob([JSON.stringify(b2b)], { type: 'application/json' }), 'gstr2b.json');
      const staged = await req('/gstr2b/upload?client_gstin=' + client, { method: 'POST', body: form });
      assert.equal(staged.status, 201);
      return req('/purchase-register/ingest', json({ client_gstin: client, import_id: staged.body.import_id }));
    };

    try {
      const prIngest = await sendCsv();
      assert.equal(prIngest.status, 202);
      const b2bIngest = await sendGstr2b();
      assert.equal(b2bIngest.status, 202);
      const deadline = Date.now() + 8000;
      let status = {};
      while (Date.now() < deadline) {
        status = await req(`/imports/${b2bIngest.body.import_id}?client_gstin=${client}`);
        if (status.body.status === 'completed') break;
        await new Promise(r => setTimeout(r, 100));
      }
      assert.equal(status.body.status, 'completed');

      const onboard = await req('/clients', json({ client_gstin: localRegistered, client_name: 'Registered Local Client' }));
      assert.equal(onboard.status, 200);

      const clientsRes = await req('/clients');
      assert.equal(clientsRes.status, 200);
      assert.deepEqual(clientsRes.body.map(c => c.client_gstin).sort(), [localRegistered, client].sort());
      const activeClient = clientsRes.body.find(c => c.client_gstin === client);
      assert.equal(activeClient.total_invoice_count, 1);
      assert.equal(activeClient.clean_match_count, 1);

      for (const localRoute of [
        `/reconciliation?source=local&client_gstin=${client}`,
        `/exports?type=summary&source=local&client_gstin=${client}`,
        `/data-quality?source=local&client_gstin=${client}`,
        `/vendor-summary?source=local&client_gstin=${client}`,
        `/analytics/risk-by-client?source=local`,
        `/analytics/trend?source=local`,
      ]) {
        const res = await req(localRoute);
        assert.equal(res.status, 200, `Expected 200 for ${localRoute}, got ${res.status}`);
      }
      assert.equal(bqQuery.mock.callCount(), 0);
    } finally {
      listener.closeAllConnections?.();
      await new Promise(resolve => listener.close(resolve));
      app.locals.close?.();
      for (const [key, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  const shutdownDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shutdown-'));
  const priorDataDir = process.env.DECISIONFORGE_DATA_DIR;
  process.env.DECISIONFORGE_DATA_DIR = shutdownDir;
  delete require.cache[require.resolve('../../server')];
  const serverSource = require('../../server');
  try {
    for (const signal of ['SIGTERM', 'SIGINT']) {
      const listener = serverSource.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      const interval = setInterval(() => {}, 10000);
      let closedApp = false;
      const fakeApp = { locals: { close: () => { closedApp = true; } } };
      let exitCode;
      let exitedResolve;
      const exited = new Promise(resolve => { exitedResolve = resolve; });
      serverSource.locals.installGracefulShutdown(listener, fakeApp, interval, code => {
        exitCode = code;
        exitedResolve();
      });
      process.emit(signal);
      await exited;
      assert.equal(exitCode, 0);
      assert.equal(closedApp, true);
    }
  } finally {
    serverSource.locals.close?.();
    if (priorDataDir === undefined) delete process.env.DECISIONFORGE_DATA_DIR;
    else process.env.DECISIONFORGE_DATA_DIR = priorDataDir;
    await fs.rm(shutdownDir, { recursive: true, force: true });
  }
});

test('F-018 SQLite connections enforce PRAGMA foreign_keys = ON across cases, imports, and reviews', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-fk-'));
  const express = require('express');
  const { DatabaseSync } = require('node:sqlite');
  const { createApp } = require('../../server/app');
  const { registerReviewRoutes } = require('../../server/routes/reconciliation');
  const prior = {
    ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
    DEMO_MODE: process.env.DEMO_MODE,
    VERCEL: process.env.VERCEL,
    DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
    DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
    DECISIONFORGE_IMPORT_DIR: process.env.DECISIONFORGE_IMPORT_DIR,
    DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR,
    DECISIONFORGE_REVIEW_DIR: process.env.DECISIONFORGE_REVIEW_DIR,
  };
  process.env.ACCESS_USERS_JSON = JSON.stringify([{ ...user(token, 'fk-tenant', [client]), user_id: 'ca', case_role: 'ca' }]);
  process.env.DEMO_MODE = 'false';
  delete process.env.VERCEL;
  process.env.DECISIONFORGE_TENANT = 'fk-tenant';
  process.env.DECISIONFORGE_DATA_DIR = dir;
  process.env.DECISIONFORGE_IMPORT_DIR = path.join(dir, 'imports');
  process.env.DECISIONFORGE_CASE_DIR = path.join(dir, 'cases');
  process.env.DECISIONFORGE_REVIEW_DIR = path.join(dir, 'reviews');
  t.after(async () => {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  const fkStates = [];
  const originalExec = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql, ...args) {
    const out = originalExec.call(this, sql, ...args);
    if (/CREATE TABLE/i.test(String(sql))) {
      fkStates.push(this.prepare('PRAGMA foreign_keys').get().foreign_keys);
    }
    return out;
  });

  const app = createApp({ dataDir: dir });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  const reviewRouter = express.Router();
  const reviews = registerReviewRoutes(reviewRouter, {
    findInvoice: async () => ({ client_gstin: client, reconciliation_id: 'a'.repeat(64) }),
    dataDir: dir, demoMode: () => false,
  });
  const reviewApp = express();
  reviewApp.use((req, _res, next) => { req.auth = { tenant: 'fk-tenant', clients: [client] }; next(); });
  reviewApp.use('/api', reviewRouter);
  const reviewServer = reviewApp.listen(0, '127.0.0.1');
  await once(reviewServer, 'listening');
  const reviewPort = reviewServer.address().port;

  try {
    const readyRes = await fetch(`http://127.0.0.1:${port}/api/local-ready`, authenticated());
    assert.equal(readyRes.status, 200);
    const revRes = await fetch(`http://127.0.0.1:${reviewPort}/api/reconciliation/review?reconciliation_id=${'a'.repeat(64)}`);
    assert.equal(revRes.status, 200);
    assert.ok(fkStates.length >= 3, `Expected at least 3 DB opens, saw ${fkStates.length}`);
    assert.ok(fkStates.every(state => state === 1), `Expected all SQLite handles to have foreign_keys=1, got ${JSON.stringify(fkStates)}`);
  } finally {
    server.closeAllConnections?.();
    reviewServer.closeAllConnections?.();
    await Promise.all([
      new Promise(resolve => server.close(resolve)),
      new Promise(resolve => reviewServer.close(resolve)),
    ]);
    app.locals.close?.();
    reviews.close?.();
  }
});

test('F-014 nil-return GSTR-2B (b2b: []) commits without quarantine and reconciles PR rows as MISSING_IN_2B', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-nil-2b-'));
  const server = await start(dir);
  try {
    const prStage = await upload(server, 'register.csv', 'text/csv', csv);
    assert.equal(prStage.status, 201);
    const prIngest = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: prStage.body.import_id, mapping }));
    assert.equal(prIngest.status, 202);

    const nil2b = { gstin: client, fp: '032026', b2b: [] };
    const bStage = await upload(server, 'nil2b.json', 'application/json', JSON.stringify(nil2b), 'gstr2b');
    assert.equal(bStage.status, 201);
    const bIngest = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: bStage.body.import_id }));
    assert.equal(bIngest.status, 202);
    assert.notEqual(bIngest.body.status, 'quarantined');

    const completed = await waitForResult(server, bIngest.body.import_id);
    assert.equal(completed.status, 'completed');

    const ledger = await server.request('/reconciliation?source=local&client_gstin=' + client);
    assert.equal(ledger.status, 200);
    assert.equal(ledger.body.total, 1);
    assert.equal(ledger.body.data[0].mismatch_type, 'MISSING_IN_2B');
  } finally {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('F-007 materialized SQLite results paginate and point-lookup without parsing all period result_json blobs', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-f007-'));
  const { openImportStore } = require('../../server/stores/import-store');
  const store = openImportStore(path.join(dir, 'imports'), 'f007-tenant');
  t.after(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const rows = Array.from({ length: 30 }, (_, i) => ({
    reconciliation_id: (i + 1).toString(16).padStart(64, '0'),
    client_gstin: client,
    vendor_gstin: vendor,
    vendor_name: 'Vendor ' + i,
    invoice_number: 'INV-' + i,
    mismatch_type: i % 2 === 0 ? 'MISSING_IN_2B' : 'CLEAN_MATCH',
    risk_label: i % 2 === 0 ? 'HIGH' : 'NONE',
    itc_at_risk: i % 2 === 0 ? (1000 + i) : 0,
    flag_type: null,
  }));
  const pr = store.stage(client, 'pr', { headers: ['a'], rows: [] }, 's1');
  const b = store.stage(client, 'gstr2b', { records: [] }, 's2');
  store.commit(client, pr.id, [], { filing_period: '2026-03', summary: {} }, false);
  const bCommitted = store.commit(client, b.id, [], { filing_period: '2026-03', summary: {} }, false);
  assert.equal(bCommitted.status, 'queued');
  const job = store.claim();
  assert.ok(store.finish(job.id, job.lease, { rows, summary: { total: 30 } }, null));

  let parseCalls = 0;
  const origParse = JSON.parse;
  t.mock.method(JSON, 'parse', function (...args) {
    parseCalls++;
    return origParse.apply(this, args);
  });

  const page = store.reconciliationPage([client], { limit: 2, offset: 1 });
  assert.equal(page.blocked, false);
  assert.equal(page.total, 30);
  assert.equal(page.data.length, 2);
  assert.ok(parseCalls <= 2, `Expected JSON.parse <= 2 times for limit=2 page, got ${parseCalls}`);

  parseCalls = 0;
  const single = store.findLocalRow([client], rows[10].reconciliation_id);
  assert.equal(single.invoice_number, 'INV-10');
  assert.equal(parseCalls, 1, `Expected 1 JSON.parse for point lookup, got ${parseCalls}`);
});

test('F-008 replacing a quarantined upload clears stale quality flags from data-quality and quality export', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-f008-'));
  const server = await start(dir);
  try {
    const prStage = await upload(server, 'register.csv', 'text/csv', csv);
    await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: prStage.body.import_id, mapping }));

    const bad2b = { ...b2b };
    delete bad2b.gstin;
    const qStage = await upload(server, 'missing.json', 'application/json', JSON.stringify(bad2b), 'gstr2b');
    const qIngest = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: qStage.body.import_id }));
    assert.equal(qIngest.body.status, 'quarantined');

    const before = await server.request('/data-quality?source=local&client_gstin=' + client);
    assert.equal(before.status, 200);
    assert.deepEqual(before.body.data.map(f => f.flag_type), ['UNKNOWN_RECIPIENT']);

    // Now upload a valid GSTR-2B for the same client & filing period -> should supersede quarantined flags
    const goodStage = await upload(server, 'fixed.json', 'application/json', JSON.stringify(b2b), 'gstr2b');
    const goodIngest = await server.request('/purchase-register/ingest', json({ client_gstin: client, import_id: goodStage.body.import_id }));
    assert.equal(goodIngest.status, 202);
    assert.equal((await waitForResult(server, goodIngest.body.import_id)).status, 'completed');

    const after = await server.request('/data-quality?source=local&client_gstin=' + client);
    assert.equal(after.status, 200);
    assert.deepEqual(after.body.data, []);

    const exportQuality = await server.request('/exports?type=quality&source=local&client_gstin=' + client);
    assert.equal(exportQuality.status, 200);
    assert.equal(exportQuality.body.total, 0);
  } finally {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
