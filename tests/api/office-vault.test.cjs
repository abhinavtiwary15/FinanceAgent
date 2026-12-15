const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { backupOffice, restoreOffice } = require('../../scripts/office-vault.cjs');
const { officeDatabasePath, manageOfficeUser, provisionOfficeUser, createOfficeAuthProvider } =
  require('../../server/auth/providers/office');
const { createOfficeDevices } = require('../../server/auth/office-devices');

test('encrypted office snapshot requires authentication before recovery and invalidates old credentials', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'finagent-office-vault-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'office');
  await fs.mkdir(source);
  const client = '29AAAAA0000A1Z5';
  const registry = JSON.stringify([{ client_gstin: client, client_name: 'Synthetic fixture' }]);
  await fs.writeFile(path.join(source, 'client_registry.json'), registry);
  const database = officeDatabasePath(source);
  const tenant = 'office-vault';
  const originalKey = provisionOfficeUser(database, {
    tenant, userId: 'reviewer', role: 'ca', admin: true, clients: [client],
  });
  const devices = createOfficeDevices(database);
  const oldDevice = devices.redeem(devices.issue('Fixture device'));
  const oldInvite = devices.issue('Pending fixture device');
  devices.close();
  const passphrase = 'test-only encrypted office passphrase';
  const archive = path.join(root, 'period.finagent-backup');
  const snapshot = await backupOffice(archive, passphrase, { DECISIONFORGE_DATA_DIR: source });
  assert.equal(snapshot.files.length, 2);
  const encrypted = await fs.readFile(archive);
  assert.ok(!encrypted.includes(Buffer.from(client)));
  assert.ok(!encrypted.includes(Buffer.from('client_registry.json')));
  await assert.rejects(backupOffice(archive, passphrase, { DECISIONFORGE_DATA_DIR: source }), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(archive), encrypted);
  const tampered = path.join(root, 'tampered.finagent-backup');
  const changed = Buffer.from(encrypted);
  changed[Math.floor(changed.length / 2)] ^= 1;
  await fs.writeFile(tampered, changed);
  for (const [file, secret, name] of [[archive, 'incorrect passphrase used for testing', 'wrong-password'],
    [tampered, passphrase, 'tampered']]) {
    const out = path.join(root, name);
    await assert.rejects(restoreOffice(file, out, secret, source), /authentication failed/);
    await assert.rejects(fs.stat(out), { code: 'ENOENT' });
  }
  const recovered = path.join(root, 'recovered');
  await restoreOffice(archive, recovered, passphrase, source);
  assert.equal(await fs.readFile(path.join(recovered, 'client_registry.json'), 'utf8'), registry);
  const recoveredDb = officeDatabasePath(recovered);
  const provider = createOfficeAuthProvider({ officeDatabase: recoveredDb, officeTenant: tenant });
  const authenticate = key => provider.authenticate({ get: () => 'Bearer ' + key });
  assert.equal(authenticate(originalKey).ok, false);
  assert.equal(authenticate(manageOfficeUser(recoveredDb, 'reviewer', 'rotate')).ok, true);
  const recoveredDevices = createOfficeDevices(recoveredDb);
  try {
    assert.equal(recoveredDevices.trusted('__Host-finagent-device=' + oldDevice), false);
    assert.equal(recoveredDevices.redeem(oldInvite), null);
  } finally {
    recoveredDevices.close();
  }
  assert.equal((await fs.readdir(source)).some(name => name.startsWith('.finagent-vault-')), false);
});
