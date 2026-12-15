const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const COOKIE = '__Host-finagent-device';
const INVITE_MS = 10 * 60_000;
const DEVICE_MS = 90 * 24 * 60 * 60_000;
const digest = value => createHash('sha256').update(value).digest('hex');

function createOfficeDevices(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS office_device_invites (
      code_sha256 TEXT PRIMARY KEY, label TEXT NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS office_devices (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, key_sha256 TEXT NOT NULL UNIQUE,
      enrolled_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER
    ) STRICT;`);
  return {
    issue(label, now = Date.now()) {
      if (typeof label !== 'string' || !label.trim() || label.length > 80 || /\p{Cc}/u.test(label)) {
        throw new Error('Provide a device label of 1 to 80 characters.');
      }
      const code = randomBytes(18).toString('base64url');
      db.prepare('DELETE FROM office_device_invites WHERE expires_at <= ?').run(now);
      db.prepare('INSERT INTO office_device_invites VALUES (?, ?, ?)').run(digest(code), label.trim(), now + INVITE_MS);
      return code;
    },
    redeem(code, now = Date.now()) {
      if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code)) return null;
      db.exec('BEGIN IMMEDIATE');
      try {
        const invite = db.prepare('DELETE FROM office_device_invites WHERE code_sha256 = ? AND expires_at > ? RETURNING label')
          .get(digest(code), now);
        if (!invite) {
          db.exec('ROLLBACK');
          return null;
        }
        const credential = randomBytes(32).toString('base64url');
        db.prepare('INSERT INTO office_devices VALUES (?, ?, ?, ?, ?, NULL)')
          .run(randomUUID(), invite.label, digest(credential), now, now + DEVICE_MS);
        db.exec('COMMIT');
        return credential;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    trusted(cookieHeader = '', now = Date.now()) {
      const match = /(?:^|;\s*)__Host-finagent-device=([A-Za-z0-9_-]{43})(?:;|$)/.exec(cookieHeader);
      return Boolean(match && db.prepare('SELECT 1 FROM office_devices WHERE key_sha256 = ? AND revoked_at IS NULL AND expires_at > ?')
        .get(digest(match[1]), now));
    },
    list() {
      return db.prepare('SELECT id, label, enrolled_at, expires_at, revoked_at FROM office_devices ORDER BY enrolled_at DESC').all();
    },
    revoke(id, now = Date.now()) {
      return db.prepare('UPDATE office_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, id).changes === 1;
    },
    close: () => db.close(),
  };
}

module.exports = { createOfficeDevices, COOKIE, DEVICE_MS };
