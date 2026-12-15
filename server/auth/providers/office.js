const { createHash, randomBytes } = require('node:crypto');
const path = require('node:path');
const { GSTIN } = require('../../middleware/read-cache');

const identifier = /^[a-zA-Z0-9_-]{1,64}$/;
const digest = token => createHash('sha256').update(token).digest('hex');
const officeDatabasePath = directory => path.join(directory, 'office-identity.sqlite');

function openDatabase(filename, readOnly) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(filename, { readOnly });
  db.exec('PRAGMA busy_timeout = 3000');
  return db;
}

function provisionOfficeUser(filename, input) {
  const { tenant, userId, role, admin = false, clients } = input;
  if (!identifier.test(tenant || '') || !identifier.test(userId || '') ||
      !['associate', 'ca'].includes(role) || typeof admin !== 'boolean' ||
      !Array.isArray(clients) || clients.length > 1000 || clients.some(client => !GSTIN.test(client))) {
    throw new Error('Provide a valid office, user ID, role and client GSTIN list.');
  }
  const username = userId.toLowerCase();
  const token = newAccessToken();
  const db = openDatabase(filename, false);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS office_users (
      user_id TEXT PRIMARY KEY, tenant TEXT NOT NULL, case_role TEXT NOT NULL,
      is_admin INTEGER NOT NULL, clients TEXT NOT NULL, token_sha256 TEXT UNIQUE,
      disabled INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    BEGIN IMMEDIATE;`);
    const firstUser = db.prepare('SELECT tenant FROM office_users LIMIT 1').get();
    if ((!firstUser && !admin) || (firstUser && firstUser.tenant !== tenant)) {
      throw new Error('The first account must be an administrator and all users must belong to this office.');
    }
    db.prepare('INSERT INTO office_users VALUES (?, ?, ?, ?, ?, ?, 0)')
      .run(username, tenant, role, Number(admin), JSON.stringify([...new Set(clients)].sort()), digest(token));
    db.exec('COMMIT');
    return token;
  } finally {
    db.close();
  }
}

function newAccessToken() {
  return randomBytes(32).toString('base64url');
}

function manageOfficeUser(filename, userId, action) {
  if (!identifier.test(userId || '') || !['rotate', 'disable'].includes(action)) {
    throw new Error('Provide a valid user ID and the rotate or disable action.');
  }
  const username = userId.toLowerCase();
  const db = openDatabase(filename, false);
  try {
    db.exec('BEGIN IMMEDIATE');
    const user = db.prepare('SELECT is_admin FROM office_users WHERE user_id = ? AND disabled = 0').get(username);
    if (!user) throw new Error('No active office user has this ID.');
    let token;
    if (action === 'disable') {
      const otherAdmin = db.prepare('SELECT 1 FROM office_users WHERE user_id <> ? AND is_admin = 1 AND disabled = 0').get(username);
      if (user.is_admin && !otherAdmin) throw new Error('Provision another administrator before disabling this one.');
      db.prepare('UPDATE office_users SET disabled = 1, token_sha256 = NULL WHERE user_id = ?').run(username);
    } else {
      token = newAccessToken();
      db.prepare('UPDATE office_users SET token_sha256 = ? WHERE user_id = ?').run(digest(token), username);
    }
    db.exec('COMMIT');
    return token;
  } finally {
    db.close();
  }
}

function createOfficeAuthProvider({ officeDatabase, officeTenant }) {
  const beforeStart = openDatabase(officeDatabase, true);
  try {
    const admin = beforeStart.prepare('SELECT 1 FROM office_users WHERE tenant = ? AND disabled = 0 AND is_admin = 1')
      .get(officeTenant);
    if (!admin) throw new Error('Provision an active administrator for this office before starting FinAgent.');
  } finally {
    beforeStart.close();
  }
  return {
    name: 'office',
    enabled: true,
    authenticate(req) {
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get('authorization') || '');
      const unauthorized = { ok: false, status: 401, code: 'AUTH_REQUIRED', error: 'A valid office access key is required.' };
      if (!match) return unauthorized;
      const key = digest(match[1]);
      const db = openDatabase(officeDatabase, true);
      try {
        const entry = db.prepare('SELECT * FROM office_users WHERE tenant = ? AND token_sha256 = ? AND disabled = 0')
          .get(officeTenant, key);
        if (!entry) return unauthorized;
        const clients = JSON.parse(entry.clients);
        const members = db.prepare('SELECT user_id, case_role, clients FROM office_users WHERE tenant = ? AND disabled = 0 ORDER BY user_id')
          .all(officeTenant);
        return {
          ok: true,
          user: { tenant: entry.tenant, user_id: entry.user_id, case_role: entry.case_role, admin: Boolean(entry.is_admin), clients },
          rateLimitKey: 'office:' + entry.user_id,
          namedFirm: true,
          caseMembers: client => clients.includes(client)
            ? members.filter(member => JSON.parse(member.clients).includes(client))
              .map(member => ({ user_id: member.user_id, role: member.case_role }))
            : [],
        };
      } finally {
        db.close();
      }
    },
  };
}

module.exports = { createOfficeAuthProvider, officeDatabasePath, provisionOfficeUser, manageOfficeUser };
