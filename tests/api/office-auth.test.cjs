const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { getAuthConfig, getGeminiKey } = require('../../server/config/env');
const { officeDatabasePath, provisionOfficeUser, manageOfficeUser } = require('../../server/auth/providers/office');
const { createOfficeDevices } = require('../../server/auth/office-devices');
const { backupLocalState, restoreLocalState } = require('../../scripts/local-state.cjs');

const clientA = '29AAAAA0000A1Z5';
const clientB = '27BBBBB1111B1Z4';

test('office mode rejects demo, shared bindings, and external provider settings', () => {
  const settings = { AUTH_MODE: 'office', DECISIONFORGE_DATA_DIR: os.tmpdir() };
  assert.equal(getAuthConfig(settings).mode, 'office');
  assert.equal(getGeminiKey({ ...settings, GEMINI_API_KEY: 'fixture' }), null);
  for (const [name, value] of Object.entries({
    DEMO_MODE: 'true', DECISIONFORGE_BIND_HOST: '0.0.0.0', GEMINI_API_KEY: 'fixture',
    CASE_GMAIL_ACCESS_TOKEN: 'fixture', BIGQUERY_PROJECT_ID: 'fixture', ACCESS_USERS_JSON: '[]',
  })) assert.throws(() => getAuthConfig({ ...settings, [name]: value }), /local-only/);
});

test('office API enforces named roles, scope, live revocation and key rotation after restore', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'finagent-office-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'office');
  await fs.mkdir(directory);
  const filename = officeDatabasePath(directory);
  const tenant = 'fixture-office';
  const admin = provisionOfficeUser(filename, { tenant, userId: 'Reviewer', role: 'ca', admin: true, clients: [clientA] });
  const associate = provisionOfficeUser(filename, { tenant, userId: 'Associate', role: 'associate', clients: [clientB] });
  assert.throws(() => manageOfficeUser(filename, 'reviewer', 'disable'), /another administrator/);
  assert.throws(() => provisionOfficeUser(filename,
    { tenant: 'other-office', userId: 'another', role: 'ca', clients: [clientA] }), /belong to this office/);
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env = {
    ...Object.fromEntries(Object.entries(original).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(key))),
    AUTH_MODE: 'office', DECISIONFORGE_TENANT: tenant, DECISIONFORGE_DATA_DIR: directory,
  };
  const { createApp } = require('../../server/app');
  async function runOffice(work) {
    const app = createApp();
    const listener = app.listen(0, '127.0.0.1');
    try {
      await once(listener, 'listening');
      const base = 'http://127.0.0.1:' + listener.address().port;
      await work((route, token, options = {}) => fetch(base + '/api/v1' + route, {
        ...options, headers: { ...options.headers, Authorization: 'Bearer ' + token },
      }));
    } finally {
      await new Promise(resolve => listener.close(resolve));
      app.locals.close();
    }
  }
  await runOffice(async request => {
    const session = await (await request('/session', admin)).json();
    assert.equal(session.user_id, 'reviewer');
    assert.equal(session.can_approve_mappings, true);
    assert.equal((await (await request('/session', associate)).json()).can_approve_mappings, false);
    assert.deepEqual(session.clients, [clientA]);
    assert.equal((await request('/reconciliation?client_gstin=' + clientA, associate)).status, 403);
    const addClient = {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_gstin: clientA, client_name: 'Synthetic office client' }),
    };
    assert.equal((await request('/clients', associate, addClient)).status, 403);
    assert.equal((await request('/clients', admin, addClient)).status, 200);
    assert.equal((await request('/health', admin, { headers: { Origin: 'https://other.example' } })).status, 403);
    manageOfficeUser(filename, 'associate', 'disable');
    assert.equal((await request('/session', associate)).status, 401);
    const nextKey = manageOfficeUser(filename, 'reviewer', 'rotate');
    assert.equal((await request('/session', admin)).status, 401);
    assert.equal((await request('/session', nextKey)).status, 200);
  });
  const oldKey = manageOfficeUser(filename, 'reviewer', 'rotate');
  const devices = createOfficeDevices(filename);
  const oldDeviceKey = devices.redeem(devices.issue('Former workstation'));
  const unusedInvite = devices.issue('Pending workstation');
  devices.close();
  const snapshot = path.join(root, 'snapshot');
  const recovered = path.join(root, 'recovered');
  await backupLocalState(snapshot);
  await restoreLocalState(snapshot, recovered);
  const recoveredDevices = createOfficeDevices(officeDatabasePath(recovered));
  try {
    assert.equal(recoveredDevices.trusted('__Host-finagent-device=' + oldDeviceKey), false);
    assert.equal(recoveredDevices.redeem(unusedInvite), null);
  } finally {
    recoveredDevices.close();
  }
  process.env.DECISIONFORGE_DATA_DIR = recovered;
  await runOffice(async request => {
    assert.equal((await request('/session', oldKey)).status, 401);
    const recoveryKey = manageOfficeUser(officeDatabasePath(recovered), 'reviewer', 'rotate');
    assert.equal((await request('/session', recoveryKey)).status, 200);
  });
});
