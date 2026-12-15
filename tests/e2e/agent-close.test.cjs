const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { token, user, authenticated } = require('../access-fixtures.cjs');

const client = '29BBBBB1111B2Z6';
const vendor = '07AAAAA0000A1Z5';
const period = '2026-03';
const recipient = 'vendor@example.test';
const pr = `Invoice,Vendor,Taxable,Date,ITC\nTARGET,${vendor},1000,2026-03-10,180`;
const mapping = { invoice_number: 'Invoice', vendor_gstin: 'Vendor', taxable_value: 'Taxable',
  invoice_date: 'Date', total_itc_claimed: 'ITC' };
const row = name => ({ inum: name, idt: '2026-03-10', txval: 1000, itc_available: 180 });
const statement = (corrected, marker = '') => JSON.stringify({
  gstin: client, fp: '032026', b2b: [{ ctin: vendor, inv: [row('OTHER'), ...(corrected ? [row('TARGET')] : [])] }],
  ...(marker && { fixture_revision: marker }),
});

const fixtureProcess = `
  const { createApp } = require('./server/app');
  let now = Date.parse('2026-04-12T09:00:00.000Z');
  let reply;
  let pauseDuringSend;
  const sent = [];
  const mailbox = {
    allows: (firm, email) => firm === 'fixture-firm' && email === 'vendor@example.test',
    send: async job => {
      sent.push({ kind: job.kind, body: job.body, thread: job.first_thread });
      if (pauseDuringSend) {
        process.send({ sent });
        await new Promise(() => {});
      }
      return { id: 'fixture-' + job.kind, threadId: 'fixture-thread' };
    },
    findReply: async job => job.first_thread === 'fixture-thread' ? reply : null,
  };
  const server = require('node:http').createServer().listen(0, '127.0.0.1');
  let app;
  server.once('listening', () => {
    process.env.DECISIONFORGE_INTAKE_ORIGIN = 'http://127.0.0.1:' + server.address().port;
    app = createApp({
      caseMailbox: mailbox, caseNow: () => now,
      chooseCaseTool: async allowed => ({
        role: 'model', parts: [{ functionCall: { name: allowed[0], args: {} } }],
      }),
    });
    server.on('request', app);
    process.send({ port: server.address().port });
  });
  process.on('message', async state => {
    now = state.now;
    reply = state.reply;
    pauseDuringSend = state.pauseDuringSend;
    try {
      await app.locals.caseOutreach.tick();
      process.send({ sent });
    } catch (error) {
      process.send({ error: error.message });
    }
  });
`;

async function start(directory) {
  const child = spawn(process.execPath, ['-e', fixtureProcess], {
    env: { ...process.env, VERCEL: '', DEMO_MODE: 'false',
      ACCESS_USERS_JSON: JSON.stringify([{ ...user(token, 'fixture-firm', [client]), user_id: 'partner', case_role: 'ca' }]),
      DECISIONFORGE_DATA_DIR: directory, DECISIONFORGE_IMPORT_DIR: '', DECISIONFORGE_CASE_DIR: '', DECISIONFORGE_REVIEW_DIR: '',
      DECISIONFORGE_TENANT: 'fixture-firm', BIGQUERY_CREDENTIALS: 'disabled-for-test',
      DECISIONFORGE_INTAKE_ORIGIN: '', CASE_GMAIL_ACCESS_TOKEN: '', GEMINI_API_KEY: '',
    },
    windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let answer;
  try {
    [answer] = await once(child, 'message', { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    child.kill();
    throw error;
  }
  return {
    async request(route, options, expected = 200) {
      const response = await fetch(`http://127.0.0.1:${answer.port}/api${route}`, authenticated(options));
      const value = await response.json();
      assert.equal(response.status, expected, route + ': ' + JSON.stringify(value));
      return value;
    },
    async tick(now, reply, pauseDuringSend = false) {
      const received = once(child, 'message', { signal: AbortSignal.timeout(10000) });
      child.send({ now, reply, pauseDuringSend });
      const [result] = await received;
      assert.equal(result.error, undefined);
      return result.sent;
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    },
  };
}
const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function ingest(server, kind, input) {
  const register = kind === 'pr';
  const form = new FormData();
  form.append('file', new Blob([input], { type: register ? 'text/csv' : 'application/json' }), register ? 'register.csv' : 'statement.json');
  const staged = await server.request('/' + (register ? 'purchase-register' : 'gstr2b') + '/upload?client_gstin=' + client,
    { method: 'POST', body: form }, 201);
  const result = await server.request('/purchase-register/ingest', json({
    client_gstin: client, import_id: staged.import_id, filing_period: period, ...(register && { mapping }),
  }), 202);
  return result;
}

async function completed(server, imported) {
  const endpoint = '/imports/' + imported.import_id + '?client_gstin=' + client;
  for (let attempt = 0; attempt < 80; attempt++) {
    const job = await server.request(endpoint);
    if (job.status === 'completed') return server.request('/imports/' + imported.import_id + '/results?client_gstin=' + client);
    assert.notEqual(job.status, 'failed', job.reconciliation_error);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Fixture reconciliation did not finish.');
}

test('judge scenario: real imports drive the agent from missing invoice through a signed close pack', { timeout: 45000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-agent-close-'));
  let app = await start(directory);
  const startTime = Date.parse('2026-04-12T09:00:00.000Z');
  const firstMessage = 'Please check the missing TARGET invoice.';
  let originalId;
  let version;
  let firstProcessSends;
  let secondProcessSends;
  try {
    const close = await app.request('/close-periods', json({ client_gstin: client, filing_period: period, owner_user_id: 'partner',
      reviewer_user_id: 'partner', due_date: '2026-04-15', expected_revision: 0 }), 201);
    const pending = await ingest(app, 'pr', pr);
    assert.equal(pending.status, 'awaiting_counterpart');
    const boardBefore = await app.request('/close-periods');
    assert.equal(boardBefore.data[0].inputs.blocker, 'Missing GSTR-2B statement');
    const initial = await completed(app, await ingest(app, 'gstr2b', statement(false)));
    const target = initial.data.find(item => item.invoice_number === 'TARGET');
    assert.equal(target.mismatch_type, 'MISSING_IN_2B');
    originalId = target.reconciliation_id;
    const opened = await app.request('/cases', json({ reconciliation_id: originalId }), 201);
    const caseRoute = '/cases/' + opened.id;
    const proposed = await app.request(caseRoute + '/investigate', json({}));
    assert.equal(proposed.investigation.action, 'prepare_outreach');
    await app.request(caseRoute + '/outreach', json({ expected_version: 1, recipient, subject: 'Review TARGET',
      first_body: firstMessage, reminder_body: 'Following up on TARGET.', reminder_at: new Date(startTime + 60000).toISOString() }), 201);
    firstProcessSends = await app.tick(startTime + 1);
    assert.deepEqual(firstProcessSends, [{ kind: 'first', body: firstMessage, thread: null }]);
    await app.stop();
    app = await start(directory);
    secondProcessSends = await app.tick(startTime + 60000, 'fixture-vendor-reply');
    assert.deepEqual(secondProcessSends, []);
    const answered = await app.request(caseRoute);
    assert.equal(answered.outreach.reply_id, 'fixture-vendor-reply');
    assert.equal(answered.outreach.messages[1].state, 'canceled');
    assert.equal(answered.investigation.action, 'wait_for_statement');
    const inspectedMail = answered.investigation.trace.find(step => step.tool === 'inspect_outreach');
    assert.equal(inspectedMail.result.first_email, 'sent');
    assert.equal(inspectedMail.result.reminder, 'canceled');
    assert.equal(inspectedMail.result.supplier_replied, true);
    assert.doesNotMatch(JSON.stringify(inspectedMail), /fixture-vendor-reply|fixture-thread|vendor@example\.test/);

    const unchanged = await completed(app, await ingest(app, 'gstr2b', statement(false, 'second')));
    assert.equal(unchanged.data.find(item => item.reconciliation_id === originalId).mismatch_type, 'MISSING_IN_2B');
    await app.tick(startTime + 360000, 'fixture-vendor-reply');
    const stillOpen = await app.request(caseRoute);
    assert.equal(stillOpen.status, 'open');
    assert.equal(stillOpen.investigation.action, 'wait_for_statement');
    assert.equal(stillOpen.outreach.reply_id, answered.outreach.reply_id);
    assert.equal(stillOpen.outreach.replied_at, answered.outreach.replied_at);

    const corrected = await completed(app, await ingest(app, 'gstr2b', statement(true)));
    const match = corrected.data.find(item => item.reconciliation_id === originalId);
    assert.equal(match.mismatch_type, 'CLEAN_MATCH');
    secondProcessSends = await app.tick(startTime + 660000, 'fixture-vendor-reply');
    const ready = await app.request(caseRoute);
    assert.equal(ready.status, 'awaiting_ca_signoff');
    assert.equal(ready.investigation.action, 'request_ca_review');
    version = ready.evidence_version;
    assert.equal(ready.evidence.at(-1).record.gstr2b_id, match.gstr2b_id);
    const signed = await app.request(caseRoute + '/sign-off', json({ expected_version: version }));
    assert.equal(signed.status, 'closed');
    assert.equal(signed.signoffs[0].actor_user_id, 'partner');
    const transitions = signed.timeline.events.filter(event => event.kind === 'outreach_state')
      .map(event => [event.details.message_kind, event.details.state]);
    assert.deepEqual(transitions, [['first', 'queued'], ['reminder', 'queued'], ['first', 'sending'],
      ['first', 'sent'], ['reminder', 'canceled']]);
    assert.equal(signed.timeline.events.filter(event => event.kind === 'supplier_reply').length, 1);
    assert.equal(signed.timeline.events.at(-1).kind, 'case_signed');
    assert.equal(signed.timeline.events.at(-1).actor_user_id, 'partner');
    assert.doesNotMatch(JSON.stringify(signed.timeline), /vendor@example\.test|Please check/);
    const packRoute = '/close-periods/' + close.id + '/pack';
    const preview = await app.request(packRoute);
    assert.equal(preview.preview.rows.find(item => item.reconciliation_id === originalId).gstr2b_id, match.gstr2b_id);
    assert.equal(preview.preview.unresolved.some(item => item.reconciliation_id === originalId), false);
    const pack = await app.request(packRoute + '/sign', json({ digest: preview.digest, disposition: 'Review the remaining unmatched source row next period.' }), 201);
    const exported = await app.request(packRoute + '/' + pack.version);
    assert.deepEqual(exported.payload, preview.preview);
    assert.deepEqual(exported.payload.cases.find(item => item.id === opened.id).events, signed.timeline.events);
    console.log('Audit history:', transitions.map(([kind, state]) => kind + ':' + state).join(' → '),
      '| one supplier reply event | signed pack contains the same history');
    assert.deepEqual(secondProcessSends, []);
    console.log(JSON.stringify({ scenario: 'corrected_after_reply', verdicts: [target.mismatch_type,
      unchanged.data.find(item => item.reconciliation_id === originalId).mismatch_type, match.mismatch_type],
    preserved_case_id: signed.id === opened.id, evidence_version: version, first_emails: firstProcessSends.length,
    reminder_emails: secondProcessSends.length, case_status: signed.status, signed_pack_version: pack.version,
    exported_rows: exported.payload.row_count, repeated_reply_preserved_timestamp: true }));
  } finally {
    await app.stop();
  }
});

test('restart during a provider send holds the uncertain delivery without retrying it', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-agent-send-restart-'));
  const startTime = Date.parse('2026-04-12T09:00:00.000Z');
  let app = await start(directory);
  try {
    await ingest(app, 'pr', pr);
    const initial = await completed(app, await ingest(app, 'gstr2b', statement(false)));
    const target = initial.data.find(item => item.invoice_number === 'TARGET');
    const opened = await app.request('/cases', json({ reconciliation_id: target.reconciliation_id }), 201);
    const route = '/cases/' + opened.id;
    await app.request(route + '/outreach', json({ expected_version: 1, recipient, subject: 'Review TARGET',
      first_body: 'Please check the missing invoice.', reminder_body: 'Following up.',
      reminder_at: new Date(startTime + 120000).toISOString() }), 201);

    const beforeRestart = await app.tick(startTime + 1, null, true);
    assert.equal(beforeRestart.length, 1);
    assert.equal((await app.request(route)).outreach.messages[0].state, 'sending');
    await app.stop();
    app = await start(directory);
    assert.deepEqual(await app.tick(startTime + 60001), []);
    assert.deepEqual(await app.tick(startTime + 120000), []);
    const afterRestart = await app.request(route);
    assert.equal(afterRestart.outreach.messages[0].state, 'needs_review');
    assert.equal(afterRestart.outreach.messages[0].reason, 'delivery_uncertain');
    assert.equal(afterRestart.outreach.messages[0].provider_id, null);
    assert.deepEqual(afterRestart.timeline.events.filter(event => event.kind === 'outreach_state' &&
      event.details.message_kind === 'first').map(event => event.details.state), ['queued', 'sending', 'needs_review']);
    console.log(JSON.stringify({ scenario: 'restart_during_send', attempts_before_restart: beforeRestart.length,
      attempts_after_restart: 0, delivery: afterRestart.outreach.messages[0].state }));
  } finally {
    await app.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('unknown amounts route to corrected intake for the affected source, without vendor outreach', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-agent-unknown-amount-'));
  const app = await start(directory);
  try {
    await ingest(app, 'pr', pr.replace(',1000,', ',,'));
    const result = await completed(app, await ingest(app, 'gstr2b', statement(true)));
    const target = result.data.find(item => item.invoice_number === 'TARGET');
    assert.equal(target.flag_type, 'UNKNOWN_AMOUNT');
    assert.equal(target.risk_label, null);
    assert.equal((await app.request('/data-quality?client_gstin=' + client)).data.some(row =>
      row.reconciliation_id === target.reconciliation_id), true);
    const detail = await app.request('/reconciliation/detail?reconciliation_id=' + target.reconciliation_id);
    assert.equal(detail.flag_type, 'UNKNOWN_AMOUNT');
    const opened = await app.request('/cases', json({ reconciliation_id: target.reconciliation_id }), 201);
    assert.ok(opened.close_period_id);
    const route = '/cases/' + opened.id;
    const planned = await app.request(route + '/investigate', json({}));
    assert.equal(planned.investigation.action, 'request_corrected_source');
    assert.deepEqual(planned.investigation.document_request.kinds, ['pr']);
    assert.equal(planned.investigation.draft, null);
    const requests = '/close-periods/' + opened.close_period_id + '/intake-requests';
    await app.request(requests, json({ kinds: planned.investigation.document_request.kinds }), 201);
    assert.deepEqual((await app.request(requests)).data.map(request => request.kinds), [['pr']]);
    const board = await app.request('/close-periods');
    assert.equal(board.data[0].cases[0].blocker, 'Corrected intake document needed');
    assert.equal(board.data[0].cases[0].flag_type, 'UNKNOWN_AMOUNT');
    assert.deepEqual(await app.tick(Date.parse('2026-04-12T09:01:00.000Z')), []);
    const duplicateRegister = pr + '\n' + pr.split('\n').at(-1);
    await completed(app, await ingest(app, 'pr', duplicateRegister));
    await app.tick(Date.parse('2026-04-12T09:05:00.000Z'));
    assert.equal((await app.request(route)).evidence_version, 1);
    const corrected = await completed(app, await ingest(app, 'pr', pr));
    const replacement = corrected.data.find(item => item.invoice_number === 'TARGET');
    assert.equal(replacement.mismatch_type, 'CLEAN_MATCH');
    assert.notEqual(replacement.reconciliation_id, target.reconciliation_id);
    assert.equal(replacement.gstr2b_id, target.gstr2b_id);
    assert.equal((await app.request('/cases', json({ reconciliation_id: replacement.reconciliation_id }))).id, opened.id);
    await app.tick(Date.parse('2026-04-12T09:10:00.000Z'));
    const ready = await app.request(route);
    assert.equal(ready.evidence_version, 2);
    assert.equal(ready.status, 'awaiting_ca_signoff');
    assert.equal(ready.investigation.action, 'request_ca_review');
    assert.equal(ready.evidence[0].record.reconciliation_id, target.reconciliation_id);
    assert.equal(ready.evidence[1].record.reconciliation_id, replacement.reconciliation_id);
    assert.equal(ready.evidence[1].event, 'replacement_evidence_linked');
    for (const id of [target.reconciliation_id, replacement.reconciliation_id]) {
      assert.equal((await app.request('/cases?reconciliation_id=' + id)).id, opened.id);
      assert.equal((await app.request('/cases', json({ reconciliation_id: id }))).id, opened.id);
    }
    assert.equal((await app.request('/reconciliation/detail?reconciliation_id=' + target.reconciliation_id)).case_evidence_archived, true);
    await app.request(route + '/sign-off', json({ expected_version: 1 }), 409);
    const signed = await app.request(route + '/sign-off', json({ expected_version: 2 }));
    assert.equal(signed.status, 'closed');
    const pack = await app.request('/close-periods/' + opened.close_period_id + '/pack');
    assert.equal(pack.preview.unresolved.some(row => row.case_id === opened.id), false);
    console.log('Unknown amount: flag retained | corrected register requested | no vendor email');
    console.log('Replacement: duplicate candidate held | same statement row confirmed | original case signed off at evidence version 2');
  } finally {
    await app.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('judge scenario: silence allows one approved reminder and escalates the unresolved case', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-agent-reminder-'));
  const app = await start(directory);
  const startTime = Date.parse('2026-04-12T09:00:00.000Z');
  const reminder = 'Please confirm whether TARGET has been corrected.';
  try {
    await ingest(app, 'pr', pr);
    const initial = await completed(app, await ingest(app, 'gstr2b', statement(false)));
    const target = initial.data.find(item => item.invoice_number === 'TARGET');
    const opened = await app.request('/cases', json({ reconciliation_id: target.reconciliation_id }), 201);
    const caseRoute = '/cases/' + opened.id;
    await app.request(caseRoute + '/outreach', json({ expected_version: 1, recipient, subject: 'Review TARGET',
      first_body: 'Please check the missing TARGET invoice.', reminder_body: reminder,
      reminder_at: new Date(startTime + 60000).toISOString() }), 201);
    assert.equal((await app.tick(startTime + 1)).length, 1);
    assert.equal((await app.tick(startTime + 59999)).length, 1);
    const onTime = await app.tick(startTime + 60000);
    assert.equal(onTime.length, 2);
    assert.deepEqual(onTime[1], { kind: 'reminder', body: reminder, thread: 'fixture-thread' });
    const reviewed = await app.tick(startTime + 60000 + 48 * 60 * 60 * 1000);
    assert.equal(reviewed.length, 2);
    const final = await app.request(caseRoute);
    assert.equal(final.status, 'open');
    assert.ok(final.outreach.escalated_at);
    assert.equal((await app.request(caseRoute + '/investigate', json({}))).investigation.action, 'escalate');
    console.log(JSON.stringify({ scenario: 'supplier_silence', first_emails: reviewed.filter(item => item.kind === 'first').length,
      reminder_emails: reviewed.filter(item => item.kind === 'reminder').length,
      reminder_thread: onTime[1].thread, case_status: final.status, escalated: Boolean(final.outreach.escalated_at) }));
  } finally {
    await app.stop();
  }
});

test('fresh statement evidence cancels a queued reminder before its due time without a supplier reply', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-agent-fresh-evidence-'));
  const app = await start(directory);
  const startTime = Date.parse('2026-04-12T09:00:00.000Z');
  try {
    await ingest(app, 'pr', pr);
    const initial = await completed(app, await ingest(app, 'gstr2b', statement(false)));
    const target = initial.data.find(item => item.invoice_number === 'TARGET');
    const opened = await app.request('/cases', json({ reconciliation_id: target.reconciliation_id }), 201);
    const route = '/cases/' + opened.id;
    await app.request(route + '/outreach', json({ expected_version: 1, recipient, subject: 'Review TARGET',
      first_body: 'Please check the missing invoice.', reminder_body: 'Following up.',
      reminder_at: new Date(startTime + 600000).toISOString() }), 201);
    assert.equal((await app.tick(startTime + 1)).length, 1);
    assert.equal((await app.request(route)).outreach.messages[1].state, 'queued');

    await completed(app, await ingest(app, 'gstr2b', statement(true)));
    assert.equal((await app.tick(startTime + 5000)).length, 1);
    const ready = await app.request(route);
    assert.equal(ready.outreach.reply_id, null);
    assert.equal(ready.outreach.messages[1].state, 'canceled');
    assert.equal(ready.outreach.messages[1].reason, 'evidence_changed');
    assert.equal(ready.status, 'awaiting_ca_signoff');
    assert.equal(ready.evidence_version, 2);
    assert.deepEqual(ready.signoffs, []);
    assert.equal((await app.tick(startTime + 600000)).length, 1);
    console.log('Fresh statement: reminder canceled before due time | no supplier reply | CA sign-off still required');
  } finally {
    await app.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('internal duplicate review preserves the extra row and closes only after verified removal and CA sign-off', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-agent-duplicate-removal-'));
  const app = await start(directory);
  const startTime = Date.parse('2026-04-12T09:00:00.000Z');
  try {
    const extra = pr.split('\n').at(-1);
    await ingest(app, 'pr', pr + '\n' + extra);
    const original = await completed(app, await ingest(app, 'gstr2b', statement(true)));
    const duplicate = original.data.find(row => row.mismatch_type === 'DUPLICATE_CLAIM');
    assert.ok(duplicate);
    const opened = await app.request('/cases', json({ reconciliation_id: duplicate.reconciliation_id }), 201);
    const route = '/cases/' + opened.id;
    const triaged = await app.request(route + '/investigate', json({}));
    assert.equal(triaged.investigation.action, 'assign_internal_review');
    assert.equal(triaged.investigation.draft, null);
    await app.request(route + '/sign-off', json({ expected_version: 1 }), 422);

    await completed(app, await ingest(app, 'pr', pr + '\n' + extra + '\n' + extra));
    assert.deepEqual(await app.tick(startTime + 1000), []);
    assert.equal((await app.request(route)).status, 'open');
    const corrected = await completed(app, await ingest(app, 'pr', pr));
    const clean = corrected.data.find(row => row.invoice_number === 'TARGET');
    assert.equal(clean.mismatch_type, 'CLEAN_MATCH');
    assert.deepEqual(await app.tick(startTime + 5000), []);
    const verified = await app.request(route);
    assert.equal(verified.status, 'awaiting_ca_signoff');
    assert.equal(verified.evidence[0].record.invoice_id, duplicate.invoice_id);
    assert.equal(verified.evidence.at(-1).record.case_resolution, 'duplicate_removed');
    assert.equal(verified.evidence.at(-1).record.canonical_reconciliation_id, clean.reconciliation_id);
    assert.equal(verified.evidence.at(-1).record.gstr2b_id, clean.gstr2b_id);
    assert.equal(verified.reconciliation_id, duplicate.reconciliation_id);
    assert.equal((await app.request('/reconciliation/detail?reconciliation_id=' + duplicate.reconciliation_id)).case_evidence_archived, true);
    await app.request(route + '/sign-off', json({ expected_version: 1 }), 409);
    assert.equal((await app.request(route + '/sign-off', json({ expected_version: verified.evidence_version }))).status, 'closed');
    const pack = await app.request('/close-periods/' + opened.close_period_id + '/pack');
    assert.equal(pack.preview.unresolved.some(item => item.case_id === opened.id), false);
    const replacementStatement = await completed(app, await ingest(app, 'gstr2b', statement(true)));
    assert.equal(replacementStatement.data.find(row => row.invoice_number === 'TARGET').gstr2b_id, clean.gstr2b_id);
    const stale = await app.request(route);
    assert.equal(stale.status, 'open');
    assert.equal(stale.duplicate_evidence_stale, true);
    assert.equal(stale.signoffs.length, 1);
    await app.tick(startTime + 6000);
    const rechecked = await app.request(route);
    assert.equal(rechecked.status, 'awaiting_ca_signoff');
    assert.equal(rechecked.evidence_version, stale.evidence_version + 1);
    assert.equal(rechecked.signoffs.length, 1);
    const rejected = await app.request(route + '/sign-off', json({ expected_version: stale.evidence_version }), 409);
    assert.equal(rejected.code, 'CASE_EVIDENCE_CHANGED');
    const pending = await app.request('/close-periods/' + opened.close_period_id + '/pack');
    assert.equal(pending.preview.unresolved.some(item => item.case_id === opened.id), true);
    const approvedAgain = await app.request(route + '/sign-off', json({ expected_version: rechecked.evidence_version }));
    assert.equal(approvedAgain.signoffs.length, 2);
    console.log('Internal duplicate: repeated extra blocked | canonical source verified | original extra preserved | new receipt requires fresh CA approval');
  } finally {
    await app.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('a quarantined replacement prevents sign-off on previously verified local evidence', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-agent-replacement-'));
  const app = await start(directory);
  try {
    await ingest(app, 'pr', pr);
    const initial = await completed(app, await ingest(app, 'gstr2b', statement(true)));
    const target = initial.data.find(item => item.invoice_number === 'TARGET');
    const opened = await app.request('/cases', json({ reconciliation_id: target.reconciliation_id }), 201);
    assert.equal(opened.status, 'awaiting_ca_signoff');
    const route = '/cases/' + opened.id;
    const invalid = { ...JSON.parse(statement(true)), totals: { b2b: { itc_available: 999 } } };
    assert.equal((await ingest(app, 'gstr2b', JSON.stringify(invalid))).status, 'quarantined');
    for (const action of ['sign-off', 'evidence', 'investigate']) {
      const blocked = await app.request(route + '/' + action, json({ expected_version: 1 }), 409);
      assert.equal(blocked.code, 'CASE_LOCAL_EVIDENCE_UNAVAILABLE');
    }
    assert.deepEqual((await app.request(route)).signoffs, []);
    await completed(app, await ingest(app, 'gstr2b', statement(true, 'replacement')));
    assert.equal((await app.request(route + '/sign-off', json({ expected_version: 1 }), 409)).code, 'CASE_EVIDENCE_CHANGED');
    const refreshed = await app.request(route);
    assert.equal(refreshed.evidence_version, 2);
    assert.equal((await app.request(route + '/sign-off', json({ expected_version: 2 }))).status, 'closed');
    console.log('Replacement safeguard: quarantined evidence blocks sign-off; valid replacement requires review of its new version.');
  } finally {
    await app.stop();
  }
});

test('a byte-identical reimport requires new evidence sign-off before a close pack can resolve a case', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-pack-receipt-'));
  const app = await start(directory);
  try {
    const close = await app.request('/close-periods', json({ client_gstin: client, filing_period: period,
      owner_user_id: 'partner', reviewer_user_id: 'partner', due_date: '2026-04-15', expected_revision: 0 }), 201);
    await ingest(app, 'pr', pr);
    const input = statement(true);
    const initial = await completed(app, await ingest(app, 'gstr2b', input));
    const target = initial.data.find(item => item.invoice_number === 'TARGET');
    const opened = await app.request('/cases', json({ reconciliation_id: target.reconciliation_id }), 201);
    const caseRoute = '/cases/' + opened.id;
    const pack = '/close-periods/' + close.id + '/pack';
    await app.request(caseRoute + '/sign-off', json({ expected_version: 1 }));
    const first = await app.request(pack);
    assert.equal(first.preview.unresolved.some(item => item.case_id === opened.id), false);
    const receipt = await app.request(pack + '/sign', json({ digest: first.digest, disposition: 'Carry the other row.' }), 201);

    const duplicate = await ingest(app, 'gstr2b', input);
    const reimported = await completed(app, duplicate);
    const same = reimported.data.find(item => item.invoice_number === 'TARGET');
    assert.equal(same.gstr2b_id, target.gstr2b_id);
    const revised = await app.request(pack);
    assert.equal(revised.preview.unresolved.find(item => item.case_id === opened.id)?.reason, 'Awaiting CA sign-off');
    const board = await app.request('/close-periods');
    assert.equal(board.data.find(item => item.id === close.id).cases.find(item => item.id === opened.id).blocker, 'Review latest import evidence');
    assert.notEqual(revised.digest, first.digest);
    assert.deepEqual((await app.request(pack + '/' + receipt.version)).payload, first.preview);
    await app.request(pack + '/sign', json({ digest: revised.digest, disposition: 'Carry the items still awaiting case review.' }), 201);
    async function aprilCarriesCase() {
      return (await app.request('/close-periods')).data.find(item => item.filing_period === '2026-04')
        .carried.some(item => item.case_id === opened.id);
    }
    assert.equal(await aprilCarriesCase(), true);
    assert.equal((await app.request(caseRoute + '/sign-off', json({ expected_version: 1 }), 409)).code, 'CASE_EVIDENCE_CHANGED');
    const signed = await app.request(caseRoute + '/sign-off', json({ expected_version: 2 }));
    assert.equal(signed.evidence.at(-1).record.statement_import_id, duplicate.import_id);
    assert.equal((await app.request(pack)).preview.unresolved.some(item => item.case_id === opened.id), false);
    assert.equal(await aprilCarriesCase(), false);
    await completed(app, await ingest(app, 'gstr2b', input));
    assert.equal(await aprilCarriesCase(), true);
    console.log('Close-pack reimport: identical source row IDs, new receipt, new CA sign-off, original pack preserved.');
  } finally {
    await app.stop();
  }
});
