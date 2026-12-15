const { createHash } = require('node:crypto');
const { GSTIN } = require('../../middleware/read-cache');

const digest = value => createHash('sha256').update(value).digest('hex');

function parseExpiry(expiresAt) {
  if (expiresAt === undefined || expiresAt === null) return null;
  if (typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > 0) return expiresAt;
  if (typeof expiresAt === 'string' && expiresAt.trim()) {
    const parsed = Date.parse(expiresAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error('Invalid token expires_at');
}

function createTokenAuthProvider({ accessUsersJson, revokedTokens = [] } = {}) {
  const users = new Map();
  const owners = new Map();
  const namedFirms = new Set();
  const revoked = new Set(revokedTokens);

  if (accessUsersJson) {
    try {
      const entries = JSON.parse(accessUsersJson);
      if (!Array.isArray(entries) || entries.length > 1000) throw new Error();
      for (const { token_sha256, tenant, clients, admin, user_id, case_role = 'associate', expires_at } of entries) {
        if (!/^[a-f0-9]{64}$/.test(token_sha256) || users.has(token_sha256) ||
            typeof tenant !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(tenant) ||
            (user_id !== undefined && (typeof user_id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(user_id))) ||
            !['associate', 'ca'].includes(case_role) || (case_role === 'ca' && !user_id) ||
            !Array.isArray(clients) || !clients.length || clients.length > 1000 ||
            clients.some(client => typeof client !== 'string' || !GSTIN.test(client))) throw new Error();
        const expiresAtMs = parseExpiry(expires_at);
        for (const client of clients) {
          if (owners.has(client) && owners.get(client) !== tenant) throw new Error();
          owners.set(client, tenant);
        }
        users.set(token_sha256, {
          tenant,
          clients: [...new Set(clients)].sort(),
          admin: admin === true,
          user_id,
          case_role,
          expires_at_ms: expiresAtMs,
        });
        if (user_id) namedFirms.add(tenant);
      }
    } catch {
      throw new Error('Invalid ACCESS_USERS_JSON configuration.');
    }
  }

  return {
    name: 'token',
    enabled: true,
    revokeTokenDigest(sha) {
      if (typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha)) revoked.add(sha);
    },
    authenticate(req, now = Date.now()) {
      const authHeader = req.get ? req.get('authorization') : req.headers?.authorization;
      const match = /^Bearer ([!-~]{16,256})$/i.exec(authHeader || '');
      const key = match && digest(match[1]);
      const entry = key && users.get(key);
      if (!entry) {
        return { ok: false, status: 401, code: 'AUTH_REQUIRED', error: 'A valid access token is required.' };
      }
      if (revoked.has(key)) {
        return { ok: false, status: 401, code: 'TOKEN_REVOKED', error: 'This access token has been revoked.' };
      }
      if (entry.expires_at_ms !== null && entry.expires_at_ms <= now) {
        return { ok: false, status: 401, code: 'TOKEN_EXPIRED', error: 'This access token has expired.' };
      }
      const { expires_at_ms: _ignored, ...user } = entry;
      return {
        ok: true,
        rateLimitKey: `token:${key}`,
        user,
        namedFirm: namedFirms.has(user.tenant),
        caseMembers: client => {
          if (!user.clients.includes(client)) return [];
          const members = [...users.values()].filter(member =>
            member.tenant === user.tenant && member.user_id && member.clients.includes(client));
          return [...new Map(members.map(member => [member.user_id,
            { user_id: member.user_id, role: member.case_role }])).values()]
            .sort((left, right) => left.user_id.localeCompare(right.user_id));
        },
      };
    },
  };
}

module.exports = { createTokenAuthProvider };
