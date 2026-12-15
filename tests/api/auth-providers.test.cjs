const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const sha256 = v => createHash('sha256').update(v).digest('hex');

test('pluggable auth providers enforce expires_at, revoked token list, open judge identity, and fail-closed firebase stub', async t => {
  const { resolveAuthProvider, createFirebaseAuthProvider } = require('../../server/auth/providers');
  const { createApp } = require('../../server/app');

  // Firebase/SSO stub must fail closed
  const firebase = createFirebaseAuthProvider();
  assert.equal(firebase.enabled, false);
  const fbAuth = await firebase.authenticate({ headers: { authorization: 'Bearer ' + 'f'.repeat(32) } });
  assert.equal(fbAuth.ok, false);
  assert.equal(fbAuth.status, 503);
  assert.equal(fbAuth.code, 'AUTH_PROVIDER_UNAVAILABLE');
  assert.throws(() => resolveAuthProvider({ mode: 'firebase', openMode: false }), /not enabled|not configured/i);

  const validToken = 'valid-expiry-token-' + 'a'.repeat(16);
  const expiredToken = 'expired-token-' + 'b'.repeat(16);
  const revokedToken = 'revoked-token-' + 'c'.repeat(16);
  const client = '27AAAAA0000A1Z5';

  const prevEnv = { ...process.env };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finagent-auth-prov-'));
  Object.assign(process.env, {
    AUTH_MODE: 'token',
    DEMO_MODE: 'false',
    ACCESS_USERS_JSON: JSON.stringify([
      {
        token_sha256: sha256(validToken),
        tenant: 'prov-firm',
        clients: [client],
        user_id: 'ca-1',
        case_role: 'ca',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      },
      {
        token_sha256: sha256(expiredToken),
        tenant: 'prov-firm',
        clients: [client],
        user_id: 'ca-2',
        case_role: 'ca',
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      },
      {
        token_sha256: sha256(revokedToken),
        tenant: 'prov-firm',
        clients: [client],
        user_id: 'ca-3',
        case_role: 'ca',
      },
    ]),
    REVOKED_TOKENS_SHA256: sha256(revokedToken),
    DECISIONFORGE_DATA_DIR: dir,
    DECISIONFORGE_IMPORT_DIR: path.join(dir, 'imports'),
    DECISIONFORGE_CASE_DIR: path.join(dir, 'cases'),
    DECISIONFORGE_REVIEW_DIR: path.join(dir, 'reviews'),
  });
  delete process.env.BIGQUERY_PROJECT_ID;

  const app = createApp({ skipAutoSeed: true });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    app.locals.close?.();
    await new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
    process.env = prevEnv;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const okRes = await fetch(`${base}/api/v1/session`, { headers: { Authorization: `Bearer ${validToken}` } });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.user_id, 'ca-1');

  const expRes = await fetch(`${base}/api/v1/session`, { headers: { Authorization: `Bearer ${expiredToken}` } });
  assert.equal(expRes.status, 401);
  assert.equal((await expRes.json()).code, 'TOKEN_EXPIRED');

  const revRes = await fetch(`${base}/api/v1/session`, { headers: { Authorization: `Bearer ${revokedToken}` } });
  assert.equal(revRes.status, 401);
  assert.equal((await revRes.json()).code, 'TOKEN_REVOKED');

  // Verify open provider preserves anonymous judge user_id and rejects invalid config
  const openProvider = resolveAuthProvider({ mode: 'open', openMode: true });
  const openOutcome = openProvider.authenticate({});
  assert.equal(openOutcome.ok, true);
  assert.equal(openOutcome.user.user_id, 'judge');
  assert.throws(() => resolveAuthProvider({
    mode: 'token',
    openMode: false,
    accessUsersJson: JSON.stringify([{ token_sha256: 'a'.repeat(64), tenant: 'f', clients: [client], expires_at: 'not-a-date' }]),
  }), /Invalid ACCESS_USERS_JSON configuration/);
});
