const { createOutreachWorker } = require('../services/case-outreach');

function createCaseBackgroundWorker({
  store,
  transaction,
  mailbox,
  now,
  evidencePollMs,
  queueEvidenceCheck,
  currentOutreachEvidence,
  readMemory,
  investigate,
  investigations,
  demoMode,
  isVercel,
}) {
  const worker = createOutreachWorker({
    store,
    transaction,
    mailbox,
    now,
    onFirstDelivery: (connection, id) => queueEvidenceCheck(connection, id, now() + evidencePollMs),
    checkEvidence: async job => {
      if (!await currentOutreachEvidence({ auth: { tenant: job.tenant, clients: [job.client_gstin] } },
        { ...job, id: job.case_id }, job.evidence_version)) return false;
      const db = store();
      const { record } = db.prepare('SELECT record FROM case_evidence WHERE case_id = ? AND version = ?')
        .get(job.case_id, job.evidence_version);
      const { contact } = readMemory(db, job.tenant, job.client_gstin, JSON.parse(record));
      const approved = db.prepare('SELECT contact_revision FROM outreach_contact_versions WHERE case_id = ?').get(job.case_id);
      return (contact?.revision ?? 0) === (approved?.contact_revision ?? 0) && (!contact || (contact.active && contact.value === job.recipient));
    },
  });

  let ticking = false;

  async function tick() {
    if (ticking || demoMode() || isVercel()) return;
    ticking = true;
    try {
      await worker.tick();
      const capacity = Math.max(0, 4 - investigations.size);
      const pendingRows = capacity > 0 ? transaction(connection => {
        connection.exec(`INSERT INTO case_agent_waits (case_id, due_at, wake_reply_id)
          SELECT case_id, replied_at, reply_id FROM case_outreach WHERE reply_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM case_agent_runs r WHERE r.case_id = case_outreach.case_id
            AND r.started_at >= case_outreach.replied_at)
          ON CONFLICT (case_id) DO UPDATE SET due_at = MIN(case_agent_waits.due_at, excluded.due_at),
            wake_reply_id = excluded.wake_reply_id WHERE case_agent_waits.wake_reply_id IS NOT excluded.wake_reply_id`);
        const rows = connection.prepare(`SELECT cases.* FROM cases JOIN case_agent_waits w ON w.case_id = cases.id
          WHERE w.due_at <= ? ORDER BY w.due_at LIMIT ?`).all(now(), capacity);
        for (const item of rows) {
          connection.prepare('UPDATE case_agent_waits SET due_at = ? WHERE case_id = ?').run(now() + evidencePollMs, item.id);
        }
        return rows;
      }) : [];
      for (const row of pendingRows) {
        if (investigations.has(row.id) || investigations.size >= 4) break;
        investigations.add(row.id);
        try {
          await investigate({ auth: { tenant: row.tenant, clients: [row.client_gstin], user_id: 'system:case-agent' } }, row, true);
        } finally {
          investigations.delete(row.id);
        }
      }
    } finally {
      ticking = false;
    }
  }

  return { tick };
}

module.exports = { createCaseBackgroundWorker, createOutreachWorker };
