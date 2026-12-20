const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { createCaseMailbox } = require('../../server/services/case-gmail');
const { installOutreach, saveApproval, readOutreach, createOutreachWorker } = require('../../server/services/case-outreach');

function seedOutreachDb(db, start, dueOffset = 60_000) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, tenant TEXT, client_gstin TEXT, reconciliation_id TEXT, filing_period TEXT);
    CREATE TABLE IF NOT EXISTS case_evidence (case_id TEXT, version INTEGER);
    CREATE TABLE IF NOT EXISTS outreach_contact_versions (case_id TEXT, contact_revision INTEGER);
    INSERT OR IGNORE INTO cases VALUES ('case-gmail-plan', 'firm', '29AAAAA0000A1Z5', 'rec-1', '2026-03');
    INSERT OR IGNORE INTO case_evidence VALUES ('case-gmail-plan', 1);
  `);
  installOutreach(db);
  saveApproval(db, 'case-gmail-plan', {
    expected_version: 1,
    recipient: 'supplier@example.test',
    subject: 'Missing invoice follow-up',
    first_body: 'Please share the updated GSTR-2B filing status.',
    reminder_body: 'Following up on our earlier invoice query.',
    due: start + dueOffset,
  }, 'ca-reviewer', start);
}

function createFakeGmailTransport(state) {
  return async (url, options = {}) => {
    if (url.endsWith('/profile')) {
      return Response.json({ emailAddress: 'firm@example.test' });
    }
    if (url.endsWith('/messages/send')) {
      const payload = JSON.parse(options.body);
      const raw = Buffer.from(payload.raw, 'base64url').toString('utf8');
      const [headers, bodyBase64] = raw.split('\r\n\r\n');
      const id = `msg-${++state.sendCount}`;
      const threadId = payload.threadId || `thread-live-sim-${++state.threadCount}`;
      state.sent.push({
        id,
        threadId,
        payloadThreadId: payload.threadId || null,
        headers,
        body: Buffer.from(bodyBase64, 'base64').toString('utf8'),
      });
      state.messagesById.set(id, {
        id,
        threadId,
        labelIds: ['SENT'],
        payload: {
          headers: [
            { name: 'Message-ID', value: `<${id}@decisionforge.invalid>` },
            { name: 'From', value: 'firm@example.test' },
          ],
        },
      });
      return Response.json({ id, threadId });
    }
    if (url.includes('/messages/')) {
      const match = url.match(/\/messages\/([^?]+)/);
      const msg = state.messagesById.get(decodeURIComponent(match[1]));
      return msg ? Response.json(msg) : new Response('Not found', { status: 404 });
    }
    if (url.includes('/threads/')) {
      return Response.json({ messages: state.threadMessages });
    }
    throw new Error(`Unexpected Gmail URL: ${url}`);
  };
}

const gmailEnv = {
  CASE_GMAIL_ACCESS_TOKEN: 'fixture-token',
  CASE_GMAIL_SENDER: 'firm@example.test',
  CASE_GMAIL_TENANT: 'firm',
  CASE_GMAIL_RECIPIENTS: 'supplier@example.test',
};

test('Gmail fake transport: send and reminder threading in same thread with In-Reply-To', async t => {
  const start = Date.parse('2026-04-12T09:00:00.000Z');
  let clock = start;
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  seedOutreachDb(db, start);

  const state = { sendCount: 0, threadCount: 0, sent: [], messagesById: new Map(), threadMessages: [] };
  const mailbox = createCaseMailbox(gmailEnv, createFakeGmailTransport(state), () => clock);
  await mailbox.check();

  const worker = createOutreachWorker({
    store: () => db,
    transaction: fn => fn(db),
    mailbox,
    now: () => clock,
    checkEvidence: async () => true,
  });

  // 1. Send first email
  await worker.tick();
  let outreach = readOutreach(db, 'case-gmail-plan');
  assert.equal(state.sendCount, 1);
  assert.equal(outreach.messages[0].state, 'sent');
  assert.equal(outreach.messages[0].provider_id, 'msg-1');
  assert.equal(outreach.messages[0].thread_id, 'thread-live-sim-1');
  assert.equal(outreach.messages[1].state, 'queued');

  // 2. Advance past due with no reply -> reminder sent in same thread with In-Reply-To
  clock = start + 60_000;
  await worker.tick();
  outreach = readOutreach(db, 'case-gmail-plan');
  assert.equal(state.sendCount, 2);
  assert.equal(state.sent[1].payloadThreadId, 'thread-live-sim-1', 'Reminder send must include outgoing threadId');
  assert.equal(outreach.messages[1].state, 'sent');
  assert.equal(outreach.messages[1].thread_id, 'thread-live-sim-1');
  assert.match(state.sent[1].headers, /In-Reply-To: <msg-1@decisionforge\.invalid>/);
  assert.match(state.sent[1].headers, /References: <msg-1@decisionforge\.invalid>/);
});

test('Gmail fake transport: real reply cancels queued reminder before due time', async t => {
  const start = Date.parse('2026-04-12T09:00:00.000Z');
  let clock = start;
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  seedOutreachDb(db, start);

  const state = { sendCount: 0, threadCount: 0, sent: [], messagesById: new Map(), threadMessages: [] };
  const mailbox = createCaseMailbox(gmailEnv, createFakeGmailTransport(state), () => clock);
  const worker = createOutreachWorker({
    store: () => db,
    transaction: fn => fn(db),
    mailbox,
    now: () => clock,
    checkEvidence: async () => true,
  });

  await worker.tick(); // sends first email
  assert.equal(state.sendCount, 1);

  // Real supplier reply arrives in thread
  state.threadMessages.push({
    id: 'reply-real-1',
    payload: {
      headers: [
        { name: 'From', value: 'Supplier <supplier@example.test>' },
        { name: 'Auto-Submitted', value: 'no' },
      ],
    },
  });

  clock = start + 30_000;
  await worker.tick();
  let outreach = readOutreach(db, 'case-gmail-plan');
  assert.equal(outreach.reply_id, 'reply-real-1');
  assert.ok(outreach.replied_at);
  assert.equal(outreach.messages[1].state, 'canceled');
  assert.equal(outreach.messages[1].reason, 'reply_received');

  // Advancing past reminder due time must never send reminder
  clock = start + 120_000;
  await worker.tick();
  assert.equal(state.sendCount, 1);
});

test('Gmail fake transport: restart recovery preserves thread, prevents duplicate send, and cancels reminder on reply', async t => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'df-gmail-restart-'));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'outreach.sqlite');

  const start = Date.parse('2026-04-12T09:00:00.000Z');
  let clock = start;
  const state = { sendCount: 0, threadCount: 0, sent: [], messagesById: new Map(), threadMessages: [] };
  const transport = createFakeGmailTransport(state);

  // Process 1: sends first email, then shuts down
  {
    const db1 = new DatabaseSync(dbPath);
    seedOutreachDb(db1, start, 180_000);
    const mailbox1 = createCaseMailbox(gmailEnv, transport, () => clock);
    const worker1 = createOutreachWorker({
      store: () => db1,
      transaction: fn => fn(db1),
      mailbox: mailbox1,
      now: () => clock,
      checkEvidence: async () => true,
    });
    await worker1.tick();
    assert.equal(state.sendCount, 1);
    db1.close();
  }

  // Auto-reply arrives while process is down -> must not cancel reminder after restart
  state.threadMessages.push({
    id: 'auto-reply-while-down',
    payload: {
      headers: [
        { name: 'From', value: 'supplier@example.test' },
        { name: 'Auto-Submitted', value: 'auto-replied' },
      ],
    },
  });

  // Process 2: fresh DB handle, fresh mailbox, fresh worker
  const db2 = new DatabaseSync(dbPath);
  try {
    const mailbox2 = createCaseMailbox(gmailEnv, transport, () => clock);
    const worker2 = createOutreachWorker({
      store: () => db2,
      transaction: fn => fn(db2),
      mailbox: mailbox2,
      now: () => clock,
      checkEvidence: async () => true,
    });

    clock = start + 30_000;
    await worker2.tick();
    let outreach = readOutreach(db2, 'case-gmail-plan');
    assert.equal(state.sendCount, 1, 'Restart must not re-send first email');
    assert.equal(outreach.reply_id, null, 'Auto-reply must not be treated as a real reply');
    assert.equal(outreach.messages[1].state, 'queued', 'Reminder must stay queued after auto-reply');

    // Real reply arrives after restart -> cancels queued reminder
    state.threadMessages.push({
      id: 'reply-after-restart',
      payload: {
        headers: [{ name: 'From', value: 'supplier@example.test' }],
      },
    });
    clock = start + 90_000;
    await worker2.tick();
    outreach = readOutreach(db2, 'case-gmail-plan');
    assert.equal(outreach.messages[0].provider_id, 'msg-1');
    assert.equal(outreach.messages[0].thread_id, 'thread-live-sim-1');
    assert.equal(outreach.reply_id, 'reply-after-restart');
    assert.equal(outreach.messages[1].state, 'canceled');
    assert.equal(outreach.messages[1].reason, 'reply_received');

    // Past reminder due time -> still no second send
    clock = start + 240_000;
    await worker2.tick();
    assert.equal(state.sendCount, 1);
  } finally {
    db2.close();
  }
});

test('Gmail fake transport: restart after uncertain send holds delivery for review without resending', async t => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'df-gmail-uncertain-'));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'outreach.sqlite');

  const start = Date.parse('2026-04-12T09:00:00.000Z');
  let clock = start;
  const state = { sendCount: 0, threadCount: 0, sent: [], messagesById: new Map(), threadMessages: [] };

  // Process 1: transitions first email to 'sending' and invokes /messages/send, then process crashes before recording receipt
  const sendStarted = Promise.withResolvers();
  const neverResolves = new Promise(() => {});
  const db1 = new DatabaseSync(dbPath);
  seedOutreachDb(db1, start, 180_000);
  const mailbox1 = createCaseMailbox(gmailEnv, async url => {
    if (url.endsWith('/profile')) return Response.json({ emailAddress: 'firm@example.test' });
    if (url.endsWith('/messages/send')) {
      state.sendCount++;
      sendStarted.resolve();
      return neverResolves;
    }
    return Response.json({ messages: [] });
  }, () => clock);
  const worker1 = createOutreachWorker({
    store: () => db1,
    transaction: fn => fn(db1),
    mailbox: mailbox1,
    now: () => clock,
    checkEvidence: async () => true,
  });
  void worker1.tick();
  await sendStarted.promise;
  assert.equal(state.sendCount, 1);
  assert.equal(readOutreach(db1, 'case-gmail-plan').messages[0].state, 'sending');
  db1.close();

  // Process 2: recovers after stale sending timeout (>60s) -> marks needs_review (delivery_uncertain) and never resends
  const db2 = new DatabaseSync(dbPath);
  try {
    const mailbox2 = createCaseMailbox(gmailEnv, createFakeGmailTransport(state), () => clock);
    const worker2 = createOutreachWorker({
      store: () => db2,
      transaction: fn => fn(db2),
      mailbox: mailbox2,
      now: () => clock,
      checkEvidence: async () => true,
    });
    clock = start + 10_000;
    await worker2.tick();
    assert.equal(state.sendCount, 1, 'Restart within stale window must not resend');
    clock = start + 65_000;
    await worker2.tick();
    const outreach = readOutreach(db2, 'case-gmail-plan');
    assert.equal(state.sendCount, 1, 'Restart after uncertain send must never resend');
    assert.equal(outreach.messages[0].state, 'needs_review');
    assert.equal(outreach.messages[0].reason, 'delivery_uncertain');
    assert.equal(outreach.messages[1].state, 'queued');
  } finally {
    db2.close();
  }
});
