const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { Writable } = require('node:stream');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { privateOfficeOrigin, readOfficeTls } = require('../server/auth/office-transport');
const { reserveOffice, officeIsReserved } = require('./office-run-lock.cjs');

const defaultConfigPath = process.env.FINAGENT_OFFICE_CONFIG ||
  path.join(process.env.LOCALAPPDATA || '', 'FinAgentOffice', 'host.json');
const appRoot = path.resolve(__dirname, '..');
const python = path.resolve(appRoot, '../runtime/python/python.exe');

function absolute(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error(label + ' must be an absolute path.');
  return path.normalize(value);
}

function configValues(tenant, data, origin, cert, key) {
  if (typeof tenant !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(tenant)) throw new Error('Provide an office ID.');
  if (typeof origin !== 'string') throw new Error('Provide the office HTTPS address.');
  return {
    tenant,
    data: absolute(data, 'Data directory'),
    origin: privateOfficeOrigin(origin).origin,
    cert: absolute(cert, 'Certificate path'),
    key: absolute(key, 'Private key path'),
  };
}

function runEnvironment(config) {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|PROGRAMDATA|SYSTEMDRIVE|FINAGENT_OLLAMA_MODEL|FINAGENT_OLLAMA_URL|FINAGENT_OLLAMA_GPU|FINAGENT_OLLAMA_PLAN_STEP_MS|FINAGENT_OLLAMA_PLAN_TOTAL_MS)$/i.test(key)));
  return {
    ...system, AUTH_MODE: 'office', DECISIONFORGE_SERVE_WEB: 'true',
    DECISIONFORGE_TENANT: config.tenant, DECISIONFORGE_DATA_DIR: config.data,
    DECISIONFORGE_OFFICE_ORIGIN: config.origin, DECISIONFORGE_OFFICE_CERT: config.cert,
    DECISIONFORGE_OFFICE_KEY: config.key, DECISIONFORGE_PYTHON: python,
  };
}

function inspectConfiguredTls(config, certFile = config.cert, keyFile = config.key) {
  return readOfficeTls({ address: new URL(config.origin), certFile, keyFile });
}

const startupSteps = {
  certificate: 'TLS certificate and key',
  workspace: 'local storage and import worker',
  listener: 'HTTPS listener',
  status: 'process status file',
};

function readStartupResult(filename) {
  try {
    const result = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (!Number.isFinite(Date.parse(result.recorded_at))) return;
    if (result.status === 'ready') console.log('Last startup completed at ' + result.recorded_at);
    if (result.status === 'failed' && Object.hasOwn(startupSteps, result.step)) {
      const reason = result.address_in_use ? ' (configured address is already in use)' : '';
      console.log('Last startup failed at ' + result.recorded_at + ': ' + startupSteps[result.step] + reason);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not read the last office startup result.');
  }
}

function writeStartupResult(filename, result) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify({ ...result, recorded_at: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, filename);
  } catch {
    console.error('Could not save the last office startup result.');
    try { fs.unlinkSync(temporary); } catch { /* best effort */ }
  }
}

async function backupPassphrase(confirm) {
  const interactive = Boolean(process.stdin.isTTY);
  const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const reader = createInterface({ input: process.stdin, output: muted, terminal: interactive, historySize: 0 });
  reader.once('SIGINT', () => reader.close());
  const lines = reader[Symbol.asyncIterator]();
  async function read(prompt) {
    if (interactive) process.stderr.write(prompt);
    const { value, done } = await lines.next();
    if (interactive) process.stderr.write('\n');
    if (done || !value) throw new Error('No backup passphrase was supplied.');
    return value;
  }
  try {
    const secret = await read('Backup passphrase: ');
    if (confirm && interactive && secret !== await read('Confirm passphrase: ')) {
      throw new Error('The passphrases do not match.');
    }
    return secret;
  } finally {
    reader.close();
  }
}

async function run(script, args, env) {
  const child = spawn(process.execPath, [path.join(appRoot, script), ...args], { env, stdio: 'inherit', cwd: appRoot });
  const forward = signal => { if (child.exitCode === null && !child.signalCode) child.kill(signal); };
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  try {
    const [code] = await once(child, 'exit');
    process.exitCode = code ?? 1;
  } finally {
    process.off('SIGINT', forward);
    process.off('SIGTERM', forward);
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const background = command === 'background' && args.length === 1;
  const configPath = background ? args[0] : defaultConfigPath;
  if (!command || command === 'help') {
    console.log('office configure OFFICE_ID DATA_DIR HTTPS_ADDRESS CERT_PEM KEY_PEM');
    console.log('office users enroll|rotate|disable|pair-code|devices|revoke-device ...');
    console.log('office certificate [REPLACEMENT_CERT_PEM REPLACEMENT_KEY_PEM]');
    console.log('office start | status | stop | backup NEW_ENCRYPTED_FILE | restore ENCRYPTED_FILE NEW_DATA_DIRECTORY');
    return;
  }
  if (command === 'restore' && args.length === 2) {
    const { restoreOffice } = require('./office-vault.cjs');
    const [archive, destination] = args.map(value => absolute(value, 'Restore path'));
    const result = await restoreOffice(archive, destination, await backupPassphrase(false), path.dirname(destination));
    console.log('Restored ' + result.files.length + ' office state files. Issue new staff keys and device codes.');
    return;
  }
  absolute(configPath, 'Host config path');
  if (command === 'configure' && args.length === 5) {
    const config = configValues(...args);
    if (!fs.statSync(config.data).isDirectory()) throw new Error('Provide an existing office data directory.');
    inspectConfiguredTls(config);
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
    console.log('Saved the office configuration.');
    return;
  }
  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const config = configValues(saved.tenant, saved.data, saved.origin, saved.cert, saved.key);
  if (command === 'certificate' && [0, 2].includes(args.length)) {
    const [cert, key] = args.map(value => absolute(value, 'Replacement TLS path'));
    const { fingerprint, expiresAt } = inspectConfiguredTls(config, cert, key);
    console.log('Certificate SHA-256: ' + fingerprint);
    console.log('Certificate expires (UTC): ' + expiresAt);
    return;
  }
  const env = runEnvironment(config);
  if (command === 'users') return run('scripts/office-users.cjs', args, env);

  const controlPath = path.join(config.data, '.office-process.json');
  const stopPath = path.join(config.data, '.office-stop');
  const startupPath = path.join(config.data, '.office-startup.json');
  if (['stop', 'status'].includes(command) && !args.length) {
    if (!await officeIsReserved(config.data)) {
      console.log('Office host stopped.');
      if (command === 'status') readStartupResult(startupPath);
      return;
    }
    const control = fs.existsSync(controlPath) ? JSON.parse(fs.readFileSync(controlPath, 'utf8')) : null;
    if (!control || !/^[a-f0-9-]{36}$/.test(control.runId) || !Number.isSafeInteger(control.pid)) {
      throw new Error('The office is busy starting or backing up. Try again shortly.');
    }
    try {
      process.kill(control.pid, 0);
    } catch (error) {
      if (error.code !== 'EPERM') throw new Error('The office is busy starting or backing up. Try again shortly.', { cause: error });
    }
    if (command === 'status') {
      console.log('Office host process ' + control.pid + ' at ' + config.origin);
      readStartupResult(startupPath);
      return;
    }
    fs.writeFileSync(stopPath, control.runId + '\n', { mode: 0o600 });
    for (let attempt = 0; attempt < 60; attempt++) {
      await delay(250);
      if (!await officeIsReserved(config.data)) {
        console.log('Office host stopped.');
        return;
      }
    }
    throw new Error('The office did not stop in time. Check the host status before backing up.');
  }

  const starting = (command === 'start' && !args.length) || background;
  if (!starting && !(command === 'backup' && args.length === 1)) {
    throw new Error('Invalid office command. Run office help for usage.');
  }
  const release = await reserveOffice(config.data);
  let startupStep = 'certificate';
  let app;
  try {
    if (starting) {
      inspectConfiguredTls(config);
      startupStep = 'workspace';
      fs.accessSync(python, fs.constants.R_OK);
      process.env = env;
      app = require('../server');
      await app.locals.checkLocalWorkspace();
      startupStep = 'listener';
      await once(app.locals.startServer(), 'listening');
      const runId = randomUUID();
      startupStep = 'status';
      try {
        fs.writeFileSync(controlPath, JSON.stringify({ pid: process.pid, runId }), { mode: 0o600 });
      } catch {
        writeStartupResult(startupPath, { status: 'failed', step: startupStep });
        console.error('Could not publish the office process status.');
        app.locals.shutdownServer(1);
        return;
      }
      writeStartupResult(startupPath, { status: 'ready' });
      const poll = setInterval(() => {
        try {
          if (fs.readFileSync(stopPath, 'utf8').trim() !== runId) return;
          clearInterval(poll);
          app.locals.shutdownServer();
        } catch (error) {
          if (error.code !== 'ENOENT') console.error('Could not read the office stop request.');
        }
      }, 250);
      poll.unref();
      process.once('exit', () => {
        for (const file of [controlPath, stopPath]) {
          try { fs.unlinkSync(file); } catch (error) {
            if (error.code !== 'ENOENT') console.error('Could not remove an office process marker.');
          }
        }
      });
      return;
    }
    const { backupOffice } = require('./office-vault.cjs');
    const result = await backupOffice(absolute(args[0], 'Backup destination'), await backupPassphrase(true), env);
    console.log('Encrypted ' + result.files.length + ' office state files.');
  } catch (error) {
    if (starting) {
      writeStartupResult(startupPath, { status: 'failed', step: startupStep, address_in_use: error.code === 'EADDRINUSE' });
      app?.locals.close?.();
    }
    release();
    throw error;
  }
  release();
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
