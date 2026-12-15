const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { BigQuery } = require('@google-cloud/bigquery');
const { createApp } = require('../../server/app');
const { openImportStore } = require('../../server/stores/import-store');
const { backupLocalState, restoreLocalState } = require('../../scripts/local-state.cjs');
const { offboardClient } = require('../../scripts/client-offboarding.cjs');
const { authenticated, token, user } = require('../access-fixtures.cjs');

test('firm cases isolate identical invoice references and persist evidence versions across restarts', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-firm-cases-'));
  const beta = 'decisionforge-case-token-beta';
  const legacy = 'decisionforge-case-token-legacy';
  const restricted = 'decisionforge-case-token-restricted';
  const ca = 'decisionforge-case-token-ca';
  const [a, b, c] = ['29AAAAA0000A1Z5', '27AAAAA0000A1Z4', '09AAAAA0000A1Z3'];
  for (const [key, value] of Object.entries({
    ACCESS_USERS_JSON: JSON.stringify([
      { ...user(token, 'firmA', [a]), user_id: 'asha' },
      { ...user(beta, 'firmB', [b]), user_id: 'asha', case_role: 'ca' },
      { ...user(ca, 'firmA', [a]), user_id: 'partner', case_role: 'ca' },
      user(legacy, 'firmA', [a]),
      { ...user(restricted, 'firmA', [c]), user_id: 'ravi' },
    ]),
    DEMO_MODE: 'false', BIGQUERY_PROJECT_ID: 'fixture-project', BIGQUERY_CREDENTIALS: '{}', DECISIONFORGE_DATA_DIR: directory,
    DECISIONFORGE_CASE_DIR: directory, VERCEL: '',
    DECISIONFORGE_TENANT: 'firmA',
  })) process.env[key] = value;
  const ids = ['a'.repeat(64), 'b'.repeat(64)];
  let statementRow = null;
  let statementAvailable = false;
  let now = Date.parse('2026-03-01T00:00:00.000Z');
  let reply = null;
  const sent = [];
  const mailbox = {
    allows: (tenant, recipient) => ['firmA', 'firmB'].includes(tenant) && recipient === 'supplier@example.test',
    send: async job => {
      sent.push(job);
      if (job.tenant === 'firmB') throw new Error('Delivery receipt lost');
      return { id: 'mail-1', threadId: 'thread-1' };
    },
    findReply: async () => reply,
  };
  t.mock.method(BigQuery.prototype, 'query', async ({ query, params }) => query.includes('gstr2b_raw')
    ? [statementAvailable && params.period === '2026-03' ? [{}] : []] : [
    [a, b].flatMap((client_gstin, index) =>
      params.authorized_clients.includes(client_gstin) && params.reconciliation_id === ids[index] ? [{
        client_gstin, reconciliation_id: ids[index], invoice_id: 'source-' + index,
        invoice_number: 'SAME-INVOICE', filing_period: '2026-03', vendor_gstin: '07AAAAA0000A1Z5',
        mismatch_type: index === 0 && statementRow ? 'CLEAN_MATCH' : 'MISSING_IN_2B',
        gstr2b_id: index === 0 ? statementRow : null,
      }] : []),
  ]);

  async function withServer(run) {
    const app = createApp({
      caseMailbox: mailbox, caseNow: () => now,
      chooseCaseTool: async allowed => ({
        role: 'model', parts: [{ functionCall: { name: allowed.includes('compare_invoice') ? 'compare_invoice' : allowed[0], args: {} } }],
      }),
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      await run(async (url, key, body) => {
        const init = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
        const route = url.startsWith('/api/') ? url : '/api/cases' + url;
        const response = await fetch('http://127.0.0.1:' + server.address().port + route,
          key ? authenticated(init, key) : init);
        return { status: response.status, body: await response.json() };
      }, app.locals.caseOutreach.tick);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }

  let first;
  let otherCase;
  let signedPackPath;
  let signedPackSnapshot;
  const approval = {
    expected_version: 1, recipient: 'supplier@example.test', subject: 'Invoice follow-up',
    first_body: 'Please check this invoice.', reminder_body: 'Following up on the invoice.',
    reminder_at: new Date(now + 60_000).toISOString(),
  };
  await withServer(async request => {
    assert.equal((await request('', null, { reconciliation_id: ids[0] })).status, 401);
    assert.equal((await request('', legacy, { reconciliation_id: ids[0] })).status, 403);
    const created = await request('', token, { reconciliation_id: ids[0] });
    console.log('Create firm case:', created.status);
    assert.equal(created.status, 201);
    first = created.body;
    assert.equal(first.owner_user_id, 'asha');
    assert.match(first.close_period_id, /^[a-f0-9-]{36}$/);
    assert.equal(first.evidence[0].record.invoice_id, 'source-0');
    const repeated = await request('', token, { reconciliation_id: ids[0] });
    assert.equal(repeated.status, 200);
    assert.deepEqual(repeated.body, first);
    assert.deepEqual((await request('?reconciliation_id=' + ids[0], token)).body, first);
    assert.equal((await request('?reconciliation_id=' + ids[0], ca)).body.can_sign_off, true);
    const concurrent = await Promise.all([
      request('', beta, { reconciliation_id: ids[1] }),
      request('', beta, { reconciliation_id: ids[1] }),
    ]);
    assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 201]);
    assert.deepEqual(concurrent[0].body, concurrent[1].body);
    assert.notEqual(concurrent[0].body.id, first.id);
    assert.notEqual(concurrent[0].body.close_period_id, first.close_period_id);
    otherCase = concurrent[0].body;
    const denied = await Promise.all([
      request('/' + first.id, beta), request('/' + first.id, restricted),
      request('/' + first.id + '/evidence', beta, { expected_version: 1 }),
      request('', beta, { reconciliation_id: ids[0] }),
    ]);
    console.log('Out-of-scope case operations:', denied.map(result => result.status));
    assert.deepEqual(denied.map(result => result.status), [404, 404, 404, 404]);
    assert.equal((await request('?reconciliation_id=' + ids[0], beta)).status, 404);
    const outreach = '/' + first.id + '/outreach';
    const investigation = '/' + first.id + '/investigate';
    const missingStatement = await request(investigation, token, {});
    assert.equal(missingStatement.body.investigation.action, 'request_statement');
    assert.equal(missingStatement.body.investigation.document_request.filing_period, '2026-03');
    assert.equal((await request(outreach, token, approval)).status, 403);
    assert.equal((await request(outreach, ca, approval)).status, 422);
    statementAvailable = true;
    const memory = '/' + first.id + '/memory';
    const contact = { kind: 'contact', value: 'supplier@example.test', expected_revision: 0, source: 'Verified vendor master' };
    assert.equal((await request(memory, token, contact)).status, 403);
    assert.equal((await request(memory, ca, contact)).body.memory.contact.value, 'supplier@example.test');
    assert.equal((await request(memory, ca, contact)).status, 409);
    assert.equal((await request('/' + otherCase.id, beta)).body.memory.contact, null);
    const playbook = { kind: 'playbook', value: 'internal_review', expected_revision: 0, source: 'Partner review protocol' };
    assert.equal((await request(memory, ca, playbook)).status, 201);
    const internally = await request(investigation, token, {});
    assert.equal(internally.body.investigation.action, 'assign_internal_review');
    assert.equal(internally.body.investigation.memory.revision, 1);
    assert.equal((await request(memory, ca, { ...playbook, expected_revision: 1, active: false })).status, 201);
    const ready = await request(investigation, token, {});
    assert.equal(ready.body.investigation.action, 'prepare_outreach');
    assert.equal(ready.body.investigation.source, 'gemini');
    assert.deepEqual(ready.body.investigation.trace.map(step => step.tool), ['compare_invoice', 'inspect_statement', 'prepare_outreach']);
    assert.equal((await request(outreach, ca, { ...approval, recipient: 'unapproved@example.test' })).status, 400);
    assert.equal((await request(outreach, ca, approval)).status, 201);
    assert.equal((await request('/' + otherCase.id + '/outreach', beta, approval)).status, 201);
    assert.equal((await request(outreach, ca, approval)).status, 409);
    assert.equal(sent.length, 0);
  });
  await withServer(async (request, tick) => {
    const queued = (await request('/' + first.id, token)).body;
    assert.equal(queued.memory.contact.approved_by, 'partner');
    assert.deepEqual(queued.outreach.messages.map(message => message.state), ['queued', 'queued']);
    await tick();
    await tick();
    await tick();
    assert.equal(sent.length, 2);
    assert.equal(sent.find(job => job.case_id === first.id).body, approval.first_body);
    assert.equal((await request('/' + otherCase.id, beta)).body.outreach.messages[0].state, 'needs_review');
    reply = 'vendor-reply-1';
    now += 60_000;
    await tick();
    const answered = (await request('/' + first.id, token)).body;
    assert.equal(answered.outreach.contact_revision, 1);
    assert.equal(answered.outreach.reply_id, reply);
    assert.deepEqual(answered.outreach.messages.map(message => message.state), ['sent', 'canceled']);
    assert.equal(answered.status, 'open');
    assert.equal(answered.investigation.action, 'wait_for_statement');
    assert.equal(sent.length, 2);
    console.log('Outreach after restart:', answered.outreach.messages.map(message => message.state),
      '| ambiguous delivery paused | send attempts:', sent.length);
    const endpoint = '/' + first.id + '/evidence';
    const signoff = '/' + first.id + '/sign-off';
    assert.equal((await request(signoff, ca, { expected_version: 1 })).status, 422);
    assert.equal((await request(signoff, beta, { expected_version: 1 })).status, 404);
    assert.deepEqual((await request(endpoint, token, { expected_version: 1 })).body.evidence, first.evidence);
    statementRow = 'statement-source-1';
    now += 300_000;
    await tick();
    const refreshed = await request('/' + first.id, token);
    assert.equal(refreshed.status, 200);
    assert.deepEqual(refreshed.body.evidence.map(entry => entry.record.mismatch_type), ['MISSING_IN_2B', 'CLEAN_MATCH']);
    assert.equal(refreshed.body.evidence[1].record.gstr2b_id, statementRow);
    assert.equal(refreshed.body.investigation.action, 'request_ca_review');
    console.log('Investigation actions:', 'request_statement → prepare_outreach →', answered.investigation.action,
      '→', refreshed.body.investigation.action);
    const stale = await request(endpoint, token, { expected_version: 1 });
    console.log('Evidence versions and stale refresh:', refreshed.body.evidence.map(entry => entry.version), stale.status);
    assert.equal(stale.status, 409);
    assert.equal(refreshed.body.status, 'awaiting_ca_signoff');
    assert.equal((await request(signoff, token, { expected_version: 2 })).status, 403);
    statementRow = 'statement-source-2';
    const superseded = await request(signoff, ca, { expected_version: 2 });
    assert.equal(superseded.status, 409);
    const signed = await request(signoff, ca, { expected_version: 3 });
    assert.equal(signed.status, 200);
    assert.equal(signed.body.status, 'closed');
    assert.equal(signed.body.signoffs[0].actor_user_id, 'partner');
    assert.equal(signed.body.signoffs[0].evidence_version, 3);
    assert.deepEqual((await request(signoff, ca, { expected_version: 3 })).body, signed.body);
    statementRow = null;
    const reopened = await request(endpoint, token, { expected_version: 3 });
    assert.equal(reopened.body.status, 'open');
    assert.deepEqual(reopened.body.signoffs, signed.body.signoffs);
    console.log('CA sign-off workflow:', superseded.status, signed.body.status, reopened.body.status);

    const board = '/api/close-periods';
    const period = { client_gstin: a, filing_period: '2026-03', owner_user_id: 'asha', reviewer_user_id: 'partner',
      due_date: '2026-03-31', expected_revision: 0, note: 'March close assignment' };
    assert.equal((await request(board, token, period)).status, 403);
    assert.equal((await request(board, beta, period)).status, 404);
    assert.equal((await request(board, ca, { ...period, reviewer_user_id: 'asha' })).status, 400);
    assert.equal((await request(board, ca, period)).status, 201);
    assert.equal((await request(board, ca, period)).status, 409);
    assert.deepEqual((await request('/api/close-members/' + a, ca)).body.map(member => member.user_id), ['asha', 'partner']);
    const beforeImports = (await request(board, ca)).body.data[0];
    assert.equal(beforeImports.inputs.coverage, 'missing');
    assert.equal(beforeImports.inputs.summary, null);
    assert.equal(beforeImports.cases[0].reconciliation_id, ids[0]);
    assert.equal(beforeImports.cases[0].vendor_gstin, '07AAAAA0000A1Z5');
    assert.equal(beforeImports.handoffs[0].note, period.note);
    assert.deepEqual((await request(board, beta)).body.data.map(entry => entry.client_gstin), [b]);
    assert.deepEqual((await request(board, restricted)).body.data, []);

    const handoff = { expected_owner: 'asha', owner_user_id: 'partner', note: 'Review supplier evidence next.' };
    const handoffRoute = '/' + first.id + '/handoff';
    assert.equal((await request(handoffRoute, ca, { ...handoff, owner_user_id: 'ravi' })).status, 400);
    const assigned = await request(handoffRoute, ca, handoff);
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.owner_user_id, 'partner');
    assert.equal(assigned.body.handoffs[0].note, handoff.note);
    assert.deepEqual(assigned.body.signoffs, signed.body.signoffs);
    assert.equal((await request(handoffRoute, ca, handoff)).status, 409);

    const importStore = openImportStore(path.join(directory, 'local-imports'), 'firmA');
    try {
      const pr = importStore.stage(a, 'pr', {}, 'fixture-pr');
      const statement = importStore.stage(a, 'gstr2b', {}, 'fixture-2b');
      importStore.commit(a, pr.id, [], { filing_period: period.filing_period }, false);
      importStore.commit(a, statement.id, [], { filing_period: period.filing_period }, false);
      const job = importStore.claim();
      importStore.finish(job.id, job.lease, { rows: [], summary: { clean_matches: 0, mismatches: 0, data_quality: 0, itc_at_risk_cents: 0 } }, null);
      const afterImports = (await request(board, ca)).body.data[0];
      assert.equal(afterImports.inputs.coverage, 'reconciled');
      assert.equal(afterImports.inputs.summary.itc_at_risk_cents, 0);
      const pack = board + '/' + afterImports.id + '/pack';
      const preview = (await request(pack, ca)).body;
      assert.deepEqual(preview.preview.inputs.map(input => input.id).sort(), [pr.id, statement.id].sort());
      assert.equal(preview.preview.row_count, 0);
      assert.equal(preview.preview.unresolved[0].case_id, first.id);
      assert.equal((await request(pack, beta)).status, 404);
      assert.equal((await request(pack + '/sign', token, { digest: preview.digest })).status, 403);
      assert.equal((await request(pack + '/sign', ca, { digest: preview.digest })).status, 422);
      const back = { owner_user_id: 'asha', expected_owner: 'partner', note: 'Return to the preparer for the next period' };
      assert.equal((await request('/' + first.id + '/handoff', ca, back)).status, 200);
      assert.equal((await request(pack + '/sign', ca, { digest: preview.digest, disposition: 'Carry forward' })).status, 412);
      const latest = (await request(pack, ca)).body;
      const approvalBody = { digest: latest.digest, disposition: 'Associate will review this while preparing April.' };
      const receipt = await request(pack + '/sign', ca, approvalBody);
      assert.equal(receipt.status, 201);
      assert.equal(receipt.body.signer, 'partner');
      assert.equal(receipt.body.carry_period, '2026-04');
      assert.deepEqual((await request(pack + '/sign', ca, approvalBody)).body, receipt.body);
      const frozen = (await request(pack + '/1', ca)).body;
      signedPackPath = pack + '/1';
      signedPackSnapshot = frozen;
      assert.deepEqual(frozen.payload, latest.preview);
      const april = (await request(board, ca)).body.data.find(entry => entry.filing_period === '2026-04');
      assert.equal(april.carried[0].owner_user_id, 'asha');
      assert.equal(april.carried[0].from_period, '2026-03');
      assert.equal(april.reviewer_user_id, 'partner');
      const later = importStore.stage(a, 'gstr2b', {}, 'fixture-2b');
      importStore.commit(a, later.id, [], { filing_period: period.filing_period }, true);
      assert.equal((await request(board, ca)).body.data[0].inputs.coverage, 'blocked');
      assert.equal((await request(pack, ca)).body.preview, null);
      assert.deepEqual((await request(pack + '/1', ca)).body, frozen);
      console.log('Period pack:', receipt.body.version, '| stale signature rejected | original preserved | carried into', april.filing_period);
      console.log('Close board:', beforeImports.inputs.coverage, '→', afterImports.inputs.coverage, '→ blocked; handoff stored with prior evidence');
    } finally {
      importStore.close();
    }
  });
  const archive = path.join(directory, 'recovery-archive');
  const restored = path.join(directory, 'recovery-data');
  await backupLocalState(archive);
  await restoreLocalState(archive, restored);
  process.env.DECISIONFORGE_DATA_DIR = restored;
  process.env.DECISIONFORGE_CASE_DIR = '';
  await withServer(async request => {
    assert.deepEqual((await request(signedPackPath, ca)).body, signedPackSnapshot);
    assert.equal((await request(signedPackPath, beta)).status, 404);
    assert.equal((await request('/' + first.id, ca)).body.memory.contact.revision, 1);
    console.log('Recovered app served the original signed pack and memory with firm scope intact');
  });
  const excluded = path.join(directory, 'offboarded-data');
  await assert.rejects(offboardClient(archive, excluded, 'firmB', a), /No matching local records/);
  await assert.rejects(fs.stat(excluded), { code: 'ENOENT' });
  const deletion = await offboardClient(archive, excluded, 'firmA', a);
  assert.equal(deletion.removed.cases, 1);
  assert.ok(deletion.removed.case_events > 0);
  assert.equal(deletion.removed.close_packs, 1);
  assert.equal(deletion.removed.imports, 3);
  assert.ok(deletion.removed.firm_memory_versions >= 1);
  process.env.DECISIONFORGE_DATA_DIR = excluded;
  await withServer(async request => {
    assert.equal((await request(signedPackPath, ca)).status, 404);
    assert.equal((await request('/' + first.id, ca)).status, 404);
    const remaining = await request('/' + otherCase.id, beta);
    assert.equal(remaining.status, 200);
    assert.equal(remaining.body.client_gstin, b);
    assert.equal(remaining.body.timeline.events[0].event_number, 1);
    assert.ok(remaining.body.timeline.events.some(event => event.kind === 'outreach_state' && event.details.reason === 'restored_snapshot'));
  });
  process.env.DECISIONFORGE_DATA_DIR = restored;
  await withServer(async request => assert.deepEqual((await request(signedPackPath, ca)).body, signedPackSnapshot));
  console.log('Offboarding drill: selected client case, pack, imports and memory removed in new copy; other firm and original archive preserved.');
});

test('F-011 auto-created and carried-forward periods default reviewer to creating CA and keep non-assigned 403', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-f011-'));
  const caOne = 'f011-ca-one-token-123456';
  const caTwo = 'f011-ca-two-token-123456';
  const assoc = 'f011-assoc-token-123456';
  const clientGstin = '29BBBBB1111B2Z6';
  const recId = 'c'.repeat(64);
  const savedEnv = {
    ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON, DEMO_MODE: process.env.DEMO_MODE,
    BIGQUERY_CREDENTIALS: process.env.BIGQUERY_CREDENTIALS, DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
    DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR, DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  Object.assign(process.env, {
    ACCESS_USERS_JSON: JSON.stringify([
      { ...user(caOne, 'firmF011', [clientGstin]), user_id: 'ca-1', case_role: 'ca' },
      { ...user(caTwo, 'firmF011', [clientGstin]), user_id: 'ca-2', case_role: 'ca' },
      { ...user(assoc, 'firmF011', [clientGstin]), user_id: 'assoc-1' },
    ]),
    DEMO_MODE: 'false', BIGQUERY_PROJECT_ID: 'fixture-project', BIGQUERY_CREDENTIALS: '{}', DECISIONFORGE_DATA_DIR: dir,
    DECISIONFORGE_CASE_DIR: dir, DECISIONFORGE_TENANT: 'firmF011',
  });
  t.mock.method(BigQuery.prototype, 'query', async () => [[{
    reconciliation_id: recId, client_gstin: clientGstin, vendor_gstin: '07AAAAA0000A1Z5',
    invoice_number: 'F011-INV', mismatch_type: 'MISSING_IN_2B', itc_at_risk: 1000,
    pr_invoice_date: '2026-05-10', filing_period: '2026-05',
  }]]);
  const importStore = openImportStore(path.join(dir, 'local-imports'), 'firmF011');
  try {
    for (const period of ['2026-05', '2026-06']) {
      const pr = importStore.stage(clientGstin, 'pr', {}, 'pr-' + period);
      const b2b = importStore.stage(clientGstin, 'gstr2b', {}, '2b-' + period);
      importStore.commit(clientGstin, pr.id, [], { filing_period: period }, false);
      importStore.commit(clientGstin, b2b.id, [], { filing_period: period }, false);
      const job = importStore.claim();
      importStore.finish(job.id, job.lease, { rows: [], summary: { clean_matches: 0, mismatches: 0, data_quality: 0, itc_at_risk_cents: 0 } }, null);
    }
  } finally {
    importStore.close();
  }
  const server = createApp({ dataDir: dir }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(res => { server.closeAllConnections?.(); server.close(res); }));
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const req = async (route, tok, body) => {
    const r = await fetch(base + route, {
      method: body ? 'POST' : 'GET',
      headers: { ...authenticated({}, tok).headers, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };

  // CA creates case on 2026-05 -> auto-created close period defaults reviewer to creating CA (ca-1)
  assert.equal((await req('/cases', caOne, { reconciliation_id: recId })).status, 201);
  const may = (await req('/close-periods', caOne)).body.data.find(p => p.filing_period === '2026-05');
  assert.equal(may.due_date, null, 'Opening a case must leave the internal deadline for the firm to set');
  assert.equal(may.reviewer_user_id, 'ca-1');
  const mayPack = (await req('/close-periods/' + may.id + '/pack', caOne)).body;
  assert.equal(mayPack.can_sign, true);
  // Different CA (ca-2) and associate still get 403
  assert.equal((await req('/close-periods/' + may.id + '/pack/sign', caTwo, { digest: mayPack.digest, disposition: 'Wrong CA' })).status, 403);
  assert.equal((await req('/close-periods/' + may.id + '/pack/sign', assoc, { digest: mayPack.digest, disposition: 'Assoc' })).status, 403);
  // Creating CA (ca-1) signs & carries forward into 2026-06 -> defaults reviewer to ca-1
  assert.equal((await req('/close-periods/' + may.id + '/pack/sign', caOne, { digest: mayPack.digest, disposition: 'Carry to June' })).status, 201);
  const june = (await req('/close-periods', caOne)).body.data.find(p => p.filing_period === '2026-06');
  assert.equal(june.due_date, null, 'Carry-forward must leave the new period deadline unset');
  assert.equal(june.reviewer_user_id, 'ca-1');
  const junePack = (await req('/close-periods/' + june.id + '/pack', caOne)).body;
  assert.equal((await req('/close-periods/' + june.id + '/pack/sign', caOne, { digest: junePack.digest, disposition: 'Close June' })).status, 201);
  // Verify UI renders assign reviewer prompt when unassigned
  const panelSource = await fs.readFile('src/features/close/ClosePackPanel.jsx', 'utf8');
  assert.match(panelSource, /Assign a CA reviewer/);
});

test('multi-step trace, case_events, close pack history, and tenant-scoped vendor history / prior period status', async t => {
  const { openImportStore } = require('../../server/stores/import-store');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-multi-trace-'));
  const clientA = '27AAAAA0000A1Z5';
  const clientB = '29BBBBB1111B2Z6';
  const sharedVendor = '07CCCCC2222C1Z3';
  const caA = 'trace-ca-a-' + 'a'.repeat(16);
  const caB = 'trace-ca-b-' + 'b'.repeat(16);
  const recA1 = 'a1'.repeat(32);
  const recA2 = 'a2'.repeat(32);
  const recB1 = 'b1'.repeat(32);

  const prior = {
    VERCEL: process.env.VERCEL,
    DEMO_MODE: process.env.DEMO_MODE,
    BIGQUERY_PROJECT_ID: process.env.BIGQUERY_PROJECT_ID,
    DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
    DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
    ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
    AUTH_MODE: process.env.AUTH_MODE,
  };
  Object.assign(process.env, {
    VERCEL: '',
    DEMO_MODE: 'false',
    BIGQUERY_PROJECT_ID: '',
    DECISIONFORGE_TENANT: 'firm-a',
    DECISIONFORGE_DATA_DIR: dir,
    AUTH_MODE: 'token',
    ACCESS_USERS_JSON: JSON.stringify([
      { ...user(caA, 'firm-a', [clientA]), user_id: 'ca-a', case_role: 'ca' },
      { ...user(caB, 'firm-b', [clientB]), user_id: 'ca-b', case_role: 'ca' },
    ]),
  });
  t.after(async () => {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  // Populate firm-a imports for 2026-04 and 2026-05 (with vendor mismatches) and firm-b imports in separate tenant
  const impDir = path.join(dir, 'local-imports');
  const storeA = openImportStore(impDir, 'firm-a');
  const rowA1 = {
    reconciliation_id: recA1, client_gstin: clientA, vendor_gstin: sharedVendor, vendor_name: 'Vendor One',
    invoice_number: 'INV-REPEAT', mismatch_type: 'MISSING_IN_2B', risk_label: 'HIGH', itc_at_risk: 1000,
    pr_invoice_date: '2026-04-10', filing_period: '2026-04',
  };
  const rowA2 = {
    reconciliation_id: recA2, client_gstin: clientA, vendor_gstin: sharedVendor, vendor_name: 'Vendor One',
    invoice_number: 'INV-REPEAT', mismatch_type: 'MISSING_IN_2B', risk_label: 'HIGH', itc_at_risk: 1000,
    pr_invoice_date: '2026-05-10', filing_period: '2026-05',
  };
  const rowA3 = {
    reconciliation_id: 'a3'.repeat(32), client_gstin: clientA, vendor_gstin: sharedVendor, vendor_name: 'Vendor One',
    invoice_number: 'INV-CLEAN', mismatch_type: 'CLEAN_MATCH', risk_label: 'NONE', itc_at_risk: 0,
    pr_invoice_date: '2026-05-11', filing_period: '2026-05', invoice_id: 'pr-a3', gstr2b_id: 'b2b-a3',
  };
  try {
    const p4 = storeA.stage(clientA, 'pr', {}, 'pr-4');
    const b4 = storeA.stage(clientA, 'gstr2b', {}, '2b-4');
    storeA.commit(clientA, p4.id, [], { filing_period: '2026-04' }, false);
    storeA.commit(clientA, b4.id, [], { filing_period: '2026-04' }, false);
    const j4 = storeA.claim();
    storeA.finish(j4.id, j4.lease, { rows: [rowA1], summary: { clean_matches: 0, mismatches: 1, data_quality: 0, itc_at_risk_cents: 100000 } }, null);

    const p5 = storeA.stage(clientA, 'pr', {}, 'pr-5');
    const b5 = storeA.stage(clientA, 'gstr2b', {}, '2b-5');
    storeA.commit(clientA, p5.id, [], { filing_period: '2026-05' }, false);
    storeA.commit(clientA, b5.id, [], { filing_period: '2026-05' }, false);
    const j5 = storeA.claim();
    storeA.finish(j5.id, j5.lease, { rows: [rowA2, rowA3], summary: { clean_matches: 1, mismatches: 1, data_quality: 0, itc_at_risk_cents: 100000 } }, null);

    // Cross-tenant isolation check directly on import-store vendorPeriodHistory
    const historyA = storeA.vendorPeriodHistory('firm-a', clientA, '2026-05', sharedVendor);
    assert.deepEqual(historyA, {
      total_invoices: 2, clean_matches: 1, mismatches: 1,
      missing_in_2b: 1, amount_mismatches: 0, timing_differences: 0, duplicate_claims: 0,
    });
    assert.equal(storeA.vendorPeriodHistory('firm-b', clientA, '2026-05', sharedVendor), null);
  } finally {
    storeA.close();
  }

  const storeB = openImportStore(impDir, 'firm-b');
  try {
    const pb = storeB.stage(clientB, 'pr', {}, 'pr-b');
    const bb = storeB.stage(clientB, 'gstr2b', {}, '2b-b');
    storeB.commit(clientB, pb.id, [], { filing_period: '2026-05' }, false);
    storeB.commit(clientB, bb.id, [], { filing_period: '2026-05' }, false);
    const jb = storeB.claim();
    storeB.finish(jb.id, jb.lease, { rows: [{
      reconciliation_id: recB1, client_gstin: clientB, vendor_gstin: sharedVendor, vendor_name: 'Vendor One',
      invoice_number: 'INV-OTHER', mismatch_type: 'AMOUNT_MISMATCH', risk_label: 'HIGH', itc_at_risk: 9999,
      pr_invoice_date: '2026-05-12', filing_period: '2026-05',
    }], summary: { clean_matches: 0, mismatches: 1, data_quality: 0, itc_at_risk_cents: 999900 } }, null);
    assert.equal(storeB.vendorPeriodHistory('firm-b', clientB, '2026-05', sharedVendor).amount_mismatches, 1);
    assert.equal(storeB.vendorPeriodHistory('firm-a', clientB, '2026-05', sharedVendor), null);
  } finally {
    storeB.close();
  }

  const stepOrder = ['inspect_statement', 'compare_invoice', 'get_case_summary', 'get_vendor_history', 'get_prior_period_status'];
  const app = createApp({
    dataDir: dir,
    chooseCaseTool: async allowed => {
      const next = stepOrder.find(name => allowed.includes(name));
      if (next) return { role: 'model', parts: [{ functionCall: { name: next, args: {} } }] };
      return { role: 'model', parts: [{ functionCall: { name: 'propose_next_action', args: { action: 'escalate' } } }] };
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(res => server.close(res));
    app.locals.close?.();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const req = async (route, tok, body) => {
    const r = await fetch(base + route, {
      method: body ? 'POST' : 'GET',
      headers: { ...authenticated({}, tok).headers, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };

  // Open prior period case (2026-04), then current period case (2026-05) and run multi-step investigation
  const c1 = await req('/cases', caA, { reconciliation_id: recA1 });
  assert.equal(c1.status, 201);
  const c2 = await req('/cases', caA, { reconciliation_id: recA2 });
  assert.equal(c2.status, 201);
  const inv = await req(`/cases/${c2.body.id}/investigate`, caA, {});
  assert.equal(inv.status, 200);
  const { investigation, timeline } = inv.body;
  assert.equal(investigation.steps.length, 5);
  assert.equal(investigation.steps[0].step, 1);
  assert.equal(investigation.steps[4].tool, 'propose_next_action');
  assert.deepEqual(investigation.steps[4].args, { action: 'escalate' });
  const priorStep = investigation.steps.find(s => s.tool === 'get_prior_period_status');
  const vendorStep = investigation.steps.find(s => s.tool === 'get_vendor_history');
  assert.ok(vendorStep || priorStep);
  if (vendorStep) assert.equal(vendorStep.result.missing_in_2b, 1);
  if (priorStep) assert.equal(priorStep.result.open_in_prior_period, true);

  const invEvent = timeline.events.find(e => e.kind === 'investigation_recorded');
  assert.ok(Array.isArray(invEvent.details.steps));
  assert.equal(invEvent.details.steps.length, 5);

  // Tenant B cannot access Tenant A's case or persisted trace
  assert.equal((await req(`/cases/${c2.body.id}`, caB)).status, 404);

  // Close pack includes step history
  const may = (await req('/close-periods', caA)).body.data.find(p => p.filing_period === '2026-05');
  const pack = (await req(`/close-periods/${may.id}/pack`, caA)).body;
  const packSign = await req(`/close-periods/${may.id}/pack/sign`, caA, { digest: pack.digest, disposition: 'Carry forward May' });
  assert.equal(packSign.status, 201);
  const signed = (await req(`/close-periods/${may.id}/pack/1`, caA)).body;
  const packCase = signed.payload.cases.find(c => c.id === c2.body.id);
  const packInvEvent = packCase.events.find(e => e.kind === 'investigation_recorded');
  assert.equal(packInvEvent.details.steps.length, 5);
});
