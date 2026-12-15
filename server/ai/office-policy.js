const { DatabaseSync } = require('node:sqlite');

const defaultPolicy = Object.freeze({ mode: 'rules', allowed_cloud: false, set_by: null, set_at: null });

function createOfficeAiPolicy({ officeDatabase, officeTenant }) {
  function withDatabase(use) {
    const db = new DatabaseSync(officeDatabase);
    try {
      db.exec(`PRAGMA busy_timeout = 3000;
        CREATE TABLE IF NOT EXISTS office_ai_policy_events (
          id INTEGER PRIMARY KEY, tenant TEXT NOT NULL,
          mode TEXT NOT NULL CHECK (mode IN ('rules','local','cloud')),
          allowed_cloud INTEGER NOT NULL CHECK (allowed_cloud IN (0,1)),
          set_by TEXT NOT NULL, set_at TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS office_ai_policy_latest ON office_ai_policy_events(tenant, id DESC)`);
      return use(db);
    } finally {
      db.close();
    }
  }

  return {
    read(tenant) {
      if (tenant !== officeTenant) return defaultPolicy;
      return withDatabase(db => {
        const event = db.prepare(`SELECT mode, allowed_cloud, set_by, set_at
          FROM office_ai_policy_events WHERE tenant = ? ORDER BY id DESC LIMIT 1`).get(tenant);
        return event ? { ...event, allowed_cloud: Boolean(event.allowed_cloud) } : defaultPolicy;
      });
    },
    update(auth, input) {
      if (auth.tenant !== officeTenant || !auth.user_id || !(auth.admin || auth.case_role === 'ca')) return null;
      const policy = {
        mode: input.mode, allowed_cloud: input.allowed_cloud && input.mode === 'cloud',
        set_by: auth.user_id, set_at: new Date().toISOString(),
      };
      // Each append is both the effective configuration change and its audit event.
      return withDatabase(db => {
        db.prepare(`INSERT INTO office_ai_policy_events (tenant, mode, allowed_cloud, set_by, set_at)
          VALUES (?, ?, ?, ?, ?)`).run(officeTenant, policy.mode, Number(policy.allowed_cloud), policy.set_by, policy.set_at);
        return policy;
      });
    },
  };
}

module.exports = { createOfficeAiPolicy, defaultPolicy };
