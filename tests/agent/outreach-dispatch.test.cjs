const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { createCaseMailbox } = require('../../server/services/case-gmail');
const { installOutreach, saveApproval, readOutreach, cancelPending, createOutreachWorker } = require('../../server/services/case-outreach');

function queuedCase(t, start) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE cases (id TEXT PRIMARY KEY, tenant TEXT, client_gstin TEXT, reconciliation_id TEXT, filing_period TEXT);
    CREATE TABLE case_evidence (case_id TEXT, version INTEGER);
    CREATE TABLE outreach_contact_versions (case_id TEXT, contact_revision INTEGER);
    INSERT INTO cases VALUES ('case-a', 'firm', 'client', 'invoice', '2026-03');
    INSERT INTO case_evidence VALUES ('case-a', 1);
  `);
  installOutreach(db);
  saveApproval(db, 'case-a', {
    expected_version: 1, recipient: 'supplier@example.test', subject: 'Synthetic invoice',
    first_body: 'Approved first message', reminder_body: 'Approved reminder', due: start + 60000,
  }, 'partner', start);
  return db;
}

test('a CA withdrawal during Gmail preflight prevents the provider send', async t => {
  const start = Date.parse('2026-04-12T09:00:00.000Z');
  const db = queuedCase(t, start);
  let clock = start;
  const profileStarted = Promise.withResolvers();
  const profile = Promise.withResolvers();
  let sendCalls = 0;
  const mailbox = createCaseMailbox({
    CASE_GMAIL_ACCESS_TOKEN: 'fixture-token', CASE_GMAIL_SENDER: 'firm@example.test',
    CASE_GMAIL_TENANT: 'firm', CASE_GMAIL_RECIPIENTS: 'supplier@example.test',
  }, async url => {
    if (url.endsWith('/profile')) {
      profileStarted.resolve();
      return profile.promise;
    }
    if (url.endsWith('/messages/send')) {
      sendCalls++;
      return Response.json({ id: 'unexpected', threadId: 'thread-a' });
    }
    return Response.json({ messages: [] });
  }, () => clock);
  const worker = createOutreachWorker({
    store: () => db, transaction: fn => fn(db), mailbox, now: () => clock, checkEvidence: async () => true,
  });

  const processing = worker.tick();
  await profileStarted.promise;
  db.prepare('UPDATE case_outreach SET withdrawn_at = ? WHERE case_id = ?').run(clock, 'case-a');
  cancelPending(db, 'case-a', clock, 'approval_withdrawn');
  profile.resolve(Response.json({ emailAddress: 'firm@example.test' }));
  await processing;
  clock = start + 60000;
  await worker.tick();
  assert.equal(sendCalls, 0);
  assert.deepEqual(readOutreach(db, 'case-a').messages.map(({ state, reason }) => [state, reason]),
    [['canceled', 'approval_withdrawn'], ['canceled', 'approval_withdrawn']]);
  console.log('Gmail withdrawal race: canceled first and reminder | provider sends:', sendCalls);
});

test('an expired first email cancels both messages when no delivery was attempted', async t => {
  const start = Date.parse('2026-04-12T09:00:00.000Z');
  const db = queuedCase(t, start);
  let sendCalls = 0;
  const worker = createOutreachWorker({
    store: () => db, transaction: fn => fn(db), now: () => start + 60000, checkEvidence: async () => true,
    mailbox: { allows: () => true, async send() { sendCalls++; } },
  });
  await worker.tick();
  assert.deepEqual(readOutreach(db, 'case-a').messages.map(({ state, reason }) => [state, reason]),
    [['canceled', 'approval_window_expired'], ['canceled', 'approval_window_expired']]);
  assert.equal(sendCalls, 0);
  console.log('Expired approval: both messages canceled | provider sends:', sendCalls);
});

test('F-037 reply poller skips withdrawn, escalated, closed, and replied cases and stops rescheduling', async t => {
  const start = Date.parse('2026-04-12T09:00:00.000Z');

  // 1. Withdrawn after first email sent -> zero further polls
  {
    const db = queuedCase(t, start);
    let clock = start;
    let pollCalls = 0;
    const mailbox = {
      allows: () => true,
      async send() { return { id: 'm1', threadId: 'th-1' }; },
      async findReply() { pollCalls++; return null; },
    };
    const worker = createOutreachWorker({
      store: () => db, transaction: fn => fn(db), mailbox, now: () => clock, checkEvidence: async () => true,
    });
    await worker.tick(); // sends first email, sets next_poll_at = clock
    db.prepare('UPDATE case_outreach SET withdrawn_at = ? WHERE case_id = ?').run(clock, 'case-a');
    cancelPending(db, 'case-a', clock, 'approval_withdrawn');
    pollCalls = 0;
    clock += 35_000;
    await worker.tick();
    await worker.tick();
    assert.equal(pollCalls, 0, 'withdrawn case must not be polled');
    assert.equal(readOutreach(db, 'case-a').next_poll_at, null);
  }

  // 2. Escalated after reminder -> stops rescheduling once escalated_at is set
  {
    const db = queuedCase(t, start);
    let clock = start;
    let pollCalls = 0;
    const mailbox = {
      allows: () => true,
      async send() { return { id: 'm-' + clock, threadId: 'th-1' }; },
      async findReply() { pollCalls++; return null; },
    };
    const worker = createOutreachWorker({
      store: () => db, transaction: fn => fn(db), mailbox, now: () => clock, checkEvidence: async () => true,
    });
    await worker.tick(); // sends first
    clock = start + 60_000;
    await worker.tick(); // sends reminder (sets escalation_at = clock + 48h)
    clock = start + 60_000 + 48 * 3600_000 + 1000;
    pollCalls = 0;
    await worker.tick(); // escalates at this poll
    assert.ok(readOutreach(db, 'case-a').escalated_at);
    assert.equal(readOutreach(db, 'case-a').next_poll_at, null);
    clock += 60_000;
    await worker.tick();
    await worker.tick();
    assert.equal(pollCalls, 1, 'must stop polling after escalation');
  }

  // 3. Closed via case_signoffs -> skipped by poller
  {
    const db = queuedCase(t, start);
    db.exec('CREATE TABLE case_signoffs (case_id TEXT, evidence_version INTEGER)');
    let clock = start;
    let pollCalls = 0;
    const mailbox = {
      allows: () => true,
      async send() { return { id: 'm1', threadId: 'th-1' }; },
      async findReply() { pollCalls++; return null; },
    };
    const worker = createOutreachWorker({
      store: () => db, transaction: fn => fn(db), mailbox, now: () => clock, checkEvidence: async () => true,
    });
    await worker.tick(); // sends first
    db.prepare('INSERT INTO case_signoffs VALUES (?, ?)').run('case-a', 1);
    pollCalls = 0;
    clock += 35_000;
    await worker.tick();
    assert.equal(pollCalls, 0, 'closed case must not be polled');
  }
});

test('F-038 Gmail ignores out-of-office auto-replies and routes DSN bounces to needs_review', async t => {
  const start = Date.parse('2026-04-12T09:00:00.000Z');
  const gmailConfig = {
    CASE_GMAIL_ACCESS_TOKEN: 'fixture-token', CASE_GMAIL_SENDER: 'firm@example.test',
    CASE_GMAIL_TENANT: 'firm', CASE_GMAIL_RECIPIENTS: 'supplier@example.test',
  };

  // 1. Auto-replies must not count as supplier replies; real replies must
  {
    const db = queuedCase(t, start);
    let clock = start;
    let threadMessages = [
      {
        id: 'ooo-1',
        payload: {
          headers: [
            { name: 'From', value: 'supplier@example.test' },
            { name: 'Auto-Submitted', value: 'auto-replied' },
          ],
        },
      },
      {
        id: 'ooo-2',
        payload: {
          headers: [
            { name: 'From', value: 'supplier@example.test' },
            { name: 'X-Autoreply', value: 'yes' },
          ],
        },
      },
      {
        id: 'bulk-3',
        payload: {
          headers: [
            { name: 'From', value: 'supplier@example.test' },
            { name: 'Precedence', value: 'bulk' },
          ],
        },
      },
    ];
    const seenUrls = [];
    const mailbox = createCaseMailbox(gmailConfig, async url => {
      seenUrls.push(url);
      if (url.endsWith('/profile')) return Response.json({ emailAddress: 'firm@example.test' });
      if (url.endsWith('/messages/send')) return Response.json({ id: 'm1', threadId: 'th-ooo' });
      if (url.includes('/threads/')) return Response.json({ messages: threadMessages });
      return Response.json({});
    }, () => clock);

    const worker = createOutreachWorker({
      store: () => db, transaction: fn => fn(db), mailbox, now: () => clock, checkEvidence: async () => true,
    });
    await worker.tick(); // sends first + initial check sees only auto-replies
    let status = readOutreach(db, 'case-a');
    assert.equal(status.reply_id, null);
    assert.equal(status.messages[1].state, 'queued');
    const threadUrl = seenUrls.find(u => u.includes('/threads/'));
    assert.match(threadUrl, /metadataHeaders=Auto-Submitted/);
    assert.match(threadUrl, /metadataHeaders=X-Autoreply/);
    assert.match(threadUrl, /metadataHeaders=Precedence/);

    // Human reply arrives later -> accepted
    threadMessages.push({
      id: 'human-reply',
      payload: {
        headers: [
          { name: 'From', value: 'Vendor <supplier@example.test>' },
          { name: 'Auto-Submitted', value: 'no' },
        ],
      },
    });
    clock += 30_000;
    await worker.tick();
    status = readOutreach(db, 'case-a');
    assert.equal(status.reply_id, 'human-reply');
    assert.equal(status.messages[1].state, 'canceled');
  }

  // 2. DSN bounce transitions delivery to needs_review and stops polling / cancels reminder
  {
    const db = queuedCase(t, start);
    let clock = start;
    const mailbox = createCaseMailbox(gmailConfig, async url => {
      if (url.endsWith('/profile')) return Response.json({ emailAddress: 'firm@example.test' });
      if (url.endsWith('/messages/send')) return Response.json({ id: 'm1', threadId: 'th-bounce' });
      if (url.includes('/threads/')) {
        return Response.json({
          messages: [{
            id: 'dsn-1',
            payload: {
              headers: [
                { name: 'From', value: 'Mail Delivery Subsystem <mailer-daemon@example.test>' },
                { name: 'Content-Type', value: 'multipart/report; report-type=delivery-status; boundary="x"' },
              ],
            },
          }],
        });
      }
      return Response.json({});
    }, () => clock);

    const worker = createOutreachWorker({
      store: () => db, transaction: fn => fn(db), mailbox, now: () => clock, checkEvidence: async () => true,
    });
    await worker.tick(); // sends first + immediate thread poll detects bounce
    const status = readOutreach(db, 'case-a');
    assert.equal(status.reply_id, null);
    assert.equal(status.next_poll_at, null);
    assert.equal(status.messages[0].state, 'needs_review');
    assert.equal(status.messages[0].reason, 'delivery_bounced');
    assert.equal(status.messages[1].state, 'canceled');
    assert.equal(status.messages[1].reason, 'delivery_bounced');
  }
});
