const { realpathSync } = require('node:fs');
const { getAuthConfig } = require('../server/config/env');
const { officeDatabasePath, manageOfficeUser, provisionOfficeUser } = require('../server/auth/providers/office');

function main() {
  const [action, userId, role, scope, option, ...extra] = process.argv.slice(2);
  const config = getAuthConfig();
  if (config.mode !== 'office') throw new Error('Set AUTH_MODE=office before managing office accounts.');
  const filename = officeDatabasePath(realpathSync(process.env.DECISIONFORGE_DATA_DIR));
  if (['pair-code', 'devices', 'revoke-device'].includes(action)) {
    if (!config.officeTransport || role) throw new Error('Specify an office HTTPS host and the correct device arguments.');
    const { createOfficeDevices } = require('../server/auth/office-devices');
    const devices = createOfficeDevices(filename);
    try {
      if (action === 'pair-code') process.stdout.write(devices.issue(userId) + '\n');
      if (action === 'devices' && !userId) console.table(devices.list());
      if (action === 'devices' && userId) throw new Error('The devices command takes no arguments.');
      if (action === 'revoke-device') {
        if (!userId || !devices.revoke(userId)) throw new Error('No active device has this ID.');
        process.stdout.write('Office device revoked.\n');
      }
    } finally {
      devices.close();
    }
    return;
  }
  let token;
  if (action === 'enroll' && role && scope && (!option || option === '--admin') && extra.length === 0) {
    token = provisionOfficeUser(filename, {
      tenant: config.officeTenant, userId, role, clients: scope === '-' ? [] : scope.split(','),
      admin: option === '--admin',
    });
  } else if (['disable', 'rotate'].includes(action) && userId && !role) {
    token = manageOfficeUser(filename, userId, action);
  } else {
    throw new Error('Usage: office-users.cjs enroll USER associate|ca GSTIN[,GSTIN...]|- [--admin], rotate|disable USER, pair-code LABEL, devices, or revoke-device ID.');
  }
  if (token) process.stdout.write(token + '\n');
  else process.stdout.write('Office account disabled.\n');
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
