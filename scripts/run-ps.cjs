const { spawnSync } = require('node:child_process');
const { statSync } = require('node:fs');
const path = require('node:path');

const installHelp = [
  'PowerShell 7 is required. Install the latest stable Windows MSI:',
  'https://learn.microsoft.com/en-us/powershell/scripting/install/install-powershell-on-windows#install-the-msi-package',
  'Or install the MSI from a terminal:',
  'winget install --id Microsoft.PowerShell --source winget --installer-type wix',
  'Reopen your terminal and retry.',
].join('\n');

function candidates(env, platform) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  function variable(name) {
    if (!windows) return env[name];
    return Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  }

  const exe = windows ? 'pwsh.exe' : 'pwsh';
  const directories = (variable('PATH') || '').split(paths.delimiter)
    .map(directory => directory.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  if (windows) {
    for (const name of ['ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)']) {
      const programFiles = variable(name);
      if (programFiles) directories.push(paths.join(programFiles, 'PowerShell', '7'));
    }
    const local = variable('LOCALAPPDATA');
    if (local) {
      const aliases = paths.join(local, 'Microsoft', 'WindowsApps');
      directories.push(aliases, paths.join(aliases, 'Microsoft.PowerShell_8wekyb3d8bbwe'));
    }
  }
  return [...new Set(directories.map(directory => paths.resolve(directory, exe)))];
}

function isFile(filename) {
  try { return statSync(filename).isFile(); } catch { return false; }
}

function runPowerShell(args, {
  env = process.env, platform = process.platform, exists = isFile, spawn = spawnSync, print = console.error,
} = {}) {
  for (const executable of candidates(env, platform)) {
    if (!exists(executable)) continue;
    const version = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
      { env, encoding: 'utf8', shell: false, timeout: 5000, windowsHide: true });
    if (version.status !== 0 || version.stdout?.trim() !== '7') continue;
    const result = spawn(executable, ['-NoProfile', '-File', ...args], { stdio: 'inherit', env, shell: false });
    if (['ENOENT', 'EACCES'].includes(result.error?.code)) continue;
    if (result.error) print('Could not start PowerShell 7 (' + (result.error.code || 'unknown error') + ').');
    return result.status ?? 1;
  }
  print(installHelp);
  return 1;
}

if (require.main === module) process.exitCode = runPowerShell(process.argv.slice(2));

module.exports = { runPowerShell };

