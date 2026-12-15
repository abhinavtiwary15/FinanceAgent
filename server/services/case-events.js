const triggers = [
  ['case_event_from_evidence', `AFTER INSERT ON case_evidence BEGIN
    INSERT INTO case_events (case_id, kind, actor_user_id, details)
    VALUES (NEW.case_id, NEW.event, NEW.actor_user_id, json_object('evidence_version', NEW.version));
  END`],
  ['case_event_from_signoff', `AFTER INSERT ON case_signoffs BEGIN
    INSERT INTO case_events (case_id, kind, actor_user_id, details)
    VALUES (NEW.case_id, 'case_signed', NEW.actor_user_id, json_object('evidence_version', NEW.evidence_version));
  END`],
  ['case_event_from_assignment', `AFTER INSERT ON close_handoffs WHEN NEW.case_id IS NOT NULL BEGIN
    INSERT INTO case_events (case_id, kind, actor_user_id, details)
    VALUES (NEW.case_id, 'case_assigned', NEW.actor_user_id, json_object('owner', NEW.next_owner));
  END`],
  ['case_event_from_approval', `AFTER INSERT ON case_outreach BEGIN
    INSERT INTO case_events (case_id, kind, actor_user_id, details)
    VALUES (NEW.case_id, 'outreach_approved', NEW.approved_by, json_object('evidence_version', NEW.evidence_version));
  END`],
  ['case_event_from_reply', `AFTER UPDATE OF reply_id ON case_outreach WHEN OLD.reply_id IS NULL AND NEW.reply_id IS NOT NULL BEGIN
    INSERT INTO case_events (case_id, kind, actor_user_id) VALUES (NEW.case_id, 'supplier_reply', 'system:case-agent');
  END`],
  ['case_event_from_escalation', `AFTER UPDATE OF escalated_at ON case_outreach WHEN OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL BEGIN
    INSERT INTO case_events (case_id, kind, actor_user_id) VALUES (NEW.case_id, 'outreach_escalated', 'system:case-agent');
  END`],
  ['case_event_from_queue', `AFTER INSERT ON case_outbox BEGIN
    INSERT INTO case_events (case_id, kind, details)
    VALUES (NEW.case_id, 'outreach_state', json_object('message_kind', NEW.kind, 'state', NEW.state));
  END`],
  ['case_event_from_delivery', `AFTER UPDATE OF state ON case_outbox WHEN OLD.state IS NOT NEW.state BEGIN
    INSERT INTO case_events (case_id, kind, details)
    VALUES (NEW.case_id, 'outreach_state', json_object('message_kind', NEW.kind, 'state', NEW.state, 'reason', NEW.reason));
  END`],
];

function installCaseEvents(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS case_events (
    sequence INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id),
    kind TEXT NOT NULL, actor_user_id TEXT, details TEXT NOT NULL DEFAULT '{}',
    recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX IF NOT EXISTS case_events_by_case ON case_events(case_id, sequence);
  ${triggers.map(([name, body]) => `CREATE TRIGGER IF NOT EXISTS ${name} ${body};`).join('\n')}`);
}

function knownCaseEventTrigger({ name, sql }) {
  return triggers.some(([expected, body]) => name === expected && sql === `CREATE TRIGGER ${expected} ${body}`);
}

function recordCaseEvent(db, id, kind, actor, details = {}) {
  db.prepare('INSERT INTO case_events (case_id, kind, actor_user_id, details) VALUES (?, ?, ?, ?)')
    .run(id, kind, actor, JSON.stringify(details));
}

function formatCaseEvent({ case_id: _case, sequence: _sequence, total: _total, details, ...event }) {
  return { ...event, details: JSON.parse(details) };
}

function recentCaseEvents(db, id) {
  const rows = db.prepare(`SELECT *, ROW_NUMBER() OVER (ORDER BY sequence) AS event_number, COUNT(*) OVER () AS total FROM case_events
    WHERE case_id = ? ORDER BY sequence DESC LIMIT 40`).all(id);
  return { events: rows.reverse().map(formatCaseEvent), total: rows[0]?.total ?? 0 };
}

module.exports = { installCaseEvents, knownCaseEventTrigger, recordCaseEvent, formatCaseEvent, recentCaseEvents };
