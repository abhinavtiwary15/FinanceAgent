const { randomUUID } = require('node:crypto');

const HOUR = 60 * 60 * 1000;
const address = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

function installOutreach(connection) {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS case_outreach (
      case_id TEXT PRIMARY KEY REFERENCES cases(id), evidence_version INTEGER NOT NULL,
      approved_by TEXT NOT NULL, approved_at INTEGER NOT NULL, withdrawn_at INTEGER,
      recipient TEXT NOT NULL, subject TEXT NOT NULL, reply_id TEXT, replied_at INTEGER,
      next_poll_at INTEGER, escalation_at INTEGER, escalated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS case_outbox (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES case_outreach(case_id),
      kind TEXT NOT NULL, body TEXT NOT NULL, due_at INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', started_at INTEGER, finished_at INTEGER,
      provider_id TEXT, thread_id TEXT, reason TEXT, UNIQUE (case_id, kind)
    );
  `);
}

function parseApproval(input, now) {
  const { expected_version, recipient, subject, first_body, reminder_body, reminder_at } = input || {};
  if (!Number.isSafeInteger(expected_version) || expected_version < 1 ||
      typeof recipient !== 'string' || recipient.length > 254 || !address.test(recipient) ||
      typeof subject !== 'string' || subject.length > 150 || /\p{Cc}/u.test(subject) || !subject.trim() ||
      ![first_body, reminder_body].every(body => typeof body === 'string' && body.trim() && body.length <= 3000 && !body.includes('\0')) ||
      typeof reminder_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(reminder_at)) return null;
  const due = Date.parse(reminder_at);
  if (!Number.isFinite(due) || new Date(due).toISOString() !== reminder_at || due < now + 60_000 || due > now + 30 * 24 * HOUR) return null;
  return { expected_version, recipient: recipient.toLowerCase(), subject, first_body, reminder_body, due };
}

function readOutreach(db, id) {
  const row = db.prepare(`SELECT o.*, c.contact_revision FROM case_outreach o
    LEFT JOIN outreach_contact_versions c USING (case_id) WHERE o.case_id = ?`).get(id);
  return row ? {
    ...row,
    messages: db.prepare('SELECT * FROM case_outbox WHERE case_id = ? ORDER BY due_at').all(id),
  } : null;
}

function cancelPending(db, id, now, reason) {
  db.prepare(`UPDATE case_outbox SET state = 'canceled', finished_at = ?, reason = ?
    WHERE case_id = ? AND state = 'queued'`).run(now, reason, id);
  db.prepare('UPDATE case_outreach SET next_poll_at = NULL WHERE case_id = ?').run(id);
}

function saveApproval(db, id, approval, actor, now) {
  if (readOutreach(db, id)) return false;
  db.prepare(`INSERT INTO case_outreach (case_id, evidence_version, approved_by, approved_at, recipient, subject)
    VALUES (?, ?, ?, ?, ?, ?)`).run(id, approval.expected_version, actor, now, approval.recipient, approval.subject);
  const queue = db.prepare('INSERT INTO case_outbox (id, case_id, kind, body, due_at) VALUES (?, ?, ?, ?, ?)');
  queue.run(randomUUID(), id, 'first', approval.first_body, now);
  queue.run(randomUUID(), id, 'reminder', approval.reminder_body, approval.due);
  return true;
}

function createOutreachWorker({ store, transaction, mailbox, now, checkEvidence, onFirstDelivery }) {
  let active = false;

  async function checkReplies(row) {
    const outcome = mailbox.checkThread
      ? await mailbox.checkThread(row)
      : { reply: await mailbox.findReply(row), bounce: false };
    const { reply, bounce } = outcome || {};
    transaction(db => {
      if (reply) {
        db.prepare(`UPDATE case_outreach SET reply_id = ?, replied_at = ?, next_poll_at = NULL
          WHERE case_id = ? AND reply_id IS NULL`).run(reply, now(), row.case_id);
        cancelPending(db, row.case_id, now(), 'reply_received');
      } else if (bounce) {
        const at = now();
        db.prepare(`UPDATE case_outbox SET state = 'needs_review', reason = 'delivery_bounced'
          WHERE case_id = ? AND state = 'sent'`).run(row.case_id);
        db.prepare('UPDATE case_outreach SET next_poll_at = NULL WHERE case_id = ? AND reply_id IS NULL').run(row.case_id);
        cancelPending(db, row.case_id, at, 'delivery_bounced');
      } else {
        const at = now();
        db.prepare(`UPDATE case_outreach SET
          escalated_at = CASE WHEN escalation_at <= ? THEN COALESCE(escalated_at, ?) ELSE escalated_at END,
          next_poll_at = CASE
            WHEN withdrawn_at IS NOT NULL OR reply_id IS NOT NULL OR escalated_at IS NOT NULL OR escalation_at <= ? THEN NULL
            ELSE ?
          END
          WHERE case_id = ? AND reply_id IS NULL`).run(at, at, at, at + 30_000, row.case_id);
      }
    });
    return reply;
  }

  async function dispatch(job) {
    if (!mailbox.allows(job.tenant, job.recipient)) {
      cancelPending(store(), job.case_id, now(), 'mailbox_scope_changed');
      return;
    }
    // Provider authentication and thread metadata must finish while dispatch can still be canceled.
    const deliver = mailbox.prepare ? await mailbox.prepare(job) : () => mailbox.send(job);
    if (store().prepare('SELECT state FROM case_outbox WHERE id = ?').get(job.id)?.state !== 'queued') return;
    if (job.kind === 'reminder' && (await checkReplies(job) ||
        store().prepare('SELECT state FROM case_outbox WHERE id = ?').get(job.id)?.state !== 'queued')) return;
    if (!await checkEvidence(job)) {
      cancelPending(store(), job.case_id, now(), 'evidence_changed');
      return;
    }
    const at = now();
    const claimed = store().prepare(`UPDATE case_outbox SET state = 'sending', started_at = ?
      WHERE id = ? AND state = 'queued' AND EXISTS (
        SELECT 1 FROM case_outreach o WHERE o.case_id = case_outbox.case_id
          AND o.withdrawn_at IS NULL AND o.reply_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM case_evidence e WHERE e.case_id = o.case_id AND e.version > o.evidence_version)
      ) AND (kind <> 'first' OR EXISTS (
        SELECT 1 FROM case_outbox r WHERE r.case_id = case_outbox.case_id AND r.kind = 'reminder' AND r.due_at > ?
      ))`).run(at, job.id, at);
    if (!claimed.changes) return;
    try {
      const { id, threadId } = await deliver();
      transaction(db => {
        const receipt = db.prepare(`UPDATE case_outbox SET state = 'sent', finished_at = ?, provider_id = ?, thread_id = ?
          WHERE id = ? AND state = 'sending'`).run(now(), id, threadId, job.id);
        if (receipt.changes && job.kind === 'first') onFirstDelivery?.(db, job.case_id);
        db.prepare(`UPDATE case_outreach SET next_poll_at = ?, escalation_at = COALESCE(?, escalation_at)
          WHERE case_id = ? AND reply_id IS NULL`).run(now(), job.kind === 'reminder' ? now() + 48 * HOUR : null, job.case_id);
      });
    } catch {
      store().prepare(`UPDATE case_outbox SET state = 'needs_review', finished_at = ?, reason = 'delivery_uncertain'
        WHERE id = ? AND state = 'sending'`).run(now(), job.id);
    }
  }

  async function tick() {
    if (!mailbox || active) return;
    active = true;
    try {
      const db = store();
      db.prepare(`UPDATE case_outbox SET state = 'needs_review', finished_at = ?, reason = 'delivery_uncertain'
        WHERE state = 'sending' AND started_at <= ?`).run(now(), now() - 60_000);
      db.prepare(`WITH expired AS MATERIALIZED (
        SELECT first.case_id FROM case_outbox first JOIN case_outbox reminder USING (case_id)
        WHERE first.kind = 'first' AND reminder.kind = 'reminder' AND reminder.due_at <= ?
          AND (first.state = 'queued' OR first.reason = 'approval_window_expired')
      )
      UPDATE case_outbox SET state = 'canceled', finished_at = ?, reason = 'approval_window_expired'
      WHERE state = 'queued' AND case_id IN (SELECT case_id FROM expired)`).run(now(), now());
      const jobs = db.prepare(`
        SELECT m.*, o.recipient, o.subject, o.evidence_version, c.tenant, c.client_gstin,
          c.reconciliation_id, c.filing_period, first.thread_id AS first_thread, first.provider_id AS first_message
        FROM case_outbox m JOIN case_outreach o USING (case_id) JOIN cases c ON c.id = m.case_id
        JOIN case_outbox first ON first.case_id = m.case_id AND first.kind = 'first'
        WHERE m.state = 'queued' AND m.due_at <= ? AND o.withdrawn_at IS NULL AND o.reply_id IS NULL
          AND (m.kind = 'first' OR first.state = 'sent')
          AND NOT EXISTS (SELECT 1 FROM case_evidence e WHERE e.case_id = m.case_id AND e.version > o.evidence_version)
        ORDER BY m.due_at LIMIT 10
      `).all(now());
      for (const job of jobs) {
        try {
          await dispatch(job);
        } catch {
          db.prepare(`UPDATE case_outbox SET state = 'needs_review', finished_at = ?, reason = 'preflight_unavailable'
            WHERE id = ? AND state = 'queued'`).run(now(), job.id);
        }
      }
      const hasSignoffs = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'case_signoffs'").get());
      const closedFilter = hasSignoffs
        ? 'AND NOT EXISTS (SELECT 1 FROM case_signoffs s WHERE s.case_id = o.case_id AND s.evidence_version >= o.evidence_version)'
        : '';
      const polls = db.prepare(`SELECT o.case_id, o.recipient, c.tenant, m.thread_id AS first_thread
        FROM case_outreach o JOIN cases c ON c.id = o.case_id JOIN case_outbox m USING (case_id)
        WHERE m.kind = 'first' AND m.state = 'sent' AND o.next_poll_at <= ?
          AND o.reply_id IS NULL AND o.withdrawn_at IS NULL AND o.escalated_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM case_evidence e WHERE e.case_id = o.case_id AND e.version > o.evidence_version)
          ${closedFilter}
        ORDER BY o.next_poll_at LIMIT 10`).all(now());
      for (const poll of polls) {
        if (!mailbox.allows(poll.tenant, poll.recipient)) continue;
        try { await checkReplies(poll); } catch {
          db.prepare('UPDATE case_outreach SET next_poll_at = ? WHERE case_id = ? AND reply_id IS NULL AND withdrawn_at IS NULL AND escalated_at IS NULL').run(now() + 60_000, poll.case_id);
        }
      }
    } finally {
      active = false;
    }
  }
  return { tick };
}

module.exports = { installOutreach, parseApproval, readOutreach, cancelPending, saveApproval, createOutreachWorker, address };
