const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

function commandResponds(executable, args) {
  return spawnSync(executable, args, { stdio: 'ignore', timeout: 5000, windowsHide: true }).status === 0;
}

function findOpenSsl(configured) {
  const candidates = configured ? [configured] : ['openssl'];
  if (!configured && process.platform === 'win32') {
    candidates.push(join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'usr', 'bin', 'openssl.exe'));
  }
  return candidates.find(executable => commandResponds(executable, ['version']));
}

function findWindowsPowerShell() {
  if (process.platform !== 'win32') return undefined;
  const command = 'powershell.exe';
  return commandResponds(command, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0']) ? command : undefined;
}

module.exports = { findOpenSsl, findWindowsPowerShell };
