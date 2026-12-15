const path = require('node:path');
const { fork } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { app, BrowserWindow, dialog, ipcMain, protocol } = require('electron');
const { privateOfficeOrigin, matchesOfficeCertificate, validateCertificatePin } = require('../server/auth/office-transport');

const root = path.resolve(__dirname, '..');
const smoke = process.argv.includes('--smoke');
protocol.registerSchemesAsPrivileged([{ scheme: 'finagent', privileges: { standard: true, secure: true } }]);
let host;

function startSampleWorkspace() {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|PROGRAMDATA|SYSTEMDRIVE)$/i.test(key)));

  return new Promise((resolve, reject) => {
    host = fork(path.join(root, 'scripts/agent-demo.cjs'), [], {
      cwd: root,
      execPath: process.env.npm_node_execpath || 'node',
      env: environment,
      silent: true,
      windowsHide: true,
    });
    host.stdout.resume();
    host.stderr.resume();
    const timer = setTimeout(() => reject(new Error('The sample workspace did not start in time.')), 25000);
    timer.unref();
    host.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    host.once('exit', code => {
      clearTimeout(timer);
      reject(new Error('The sample workspace stopped during startup (code ' + code + ').'));
    });
    host.on('message', ({ samplePort } = {}) => {
      if (!Number.isInteger(samplePort) || samplePort < 1 || samplePort > 65535) return;
      clearTimeout(timer);
      resolve('http://127.0.0.1:' + samplePort);
    });
  });
}

function configurePinnedOffice(session, address, expectedPin) {
  session.setCertificateVerifyProc((request, callback) =>
    callback(matchesOfficeCertificate(request, address, expectedPin) ? 0 : -2));
}

function commandLineOffice() {
  const joinArg = process.argv.find(arg => arg.startsWith('--join='));
  const pinArg = process.argv.find(arg => arg.startsWith('--pin='));
  if ((process.argv.includes('--office') || joinArg || pinArg) && !(joinArg && pinArg)) {
    throw new Error('Joining an office requires both --join and --pin.');
  }
  return joinArg ? {
    address: privateOfficeOrigin(joinArg.slice('--join='.length)),
    pin: validateCertificatePin(pinArg.slice('--pin='.length)),
  } : null;
}

async function openWorkspace(office) {
  const { address, pin } = office || {};
  if (!address && !require('node:fs').existsSync(path.join(root, 'dist', 'index.html'))) {
    throw new Error('Build the workspace with npm run build before opening the desktop preview.');
  }
  const origin = address ? address.origin : await startSampleWorkspace();
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 840,
    minHeight: 600,
    title: address ? 'FinAgent | Office workspace' : 'FinAgent | Sample workspace',
    show: !smoke,
    webPreferences: {
      partition: address ? 'persist:finagent-office-' + pin.replaceAll(':', '').toLowerCase() : 'finagent-sample',
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  const allows = url => URL.canParse(url) && new URL(url).origin === origin;
  const { session } = window.webContents;
  if (smoke) window.webContents.on('render-process-gone', (_event, details) => {
    console.error('Workspace renderer stopped:', details.reason, details.exitCode);
  });
  if (address) configurePinnedOffice(session, address, pin);
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allows(details.url) }));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-redirect']) {
    window.webContents.on(event, (navigation, url) => {
      if (!allows(navigation.url || url)) navigation.preventDefault();
    });
  }
  host?.once('exit', () => {
    if (!window.isDestroyed()) window.setTitle('FinAgent | Sample workspace disconnected');
  });
  try {
    await window.loadURL(origin + (address ? '/office/pair' : '/#/close'));
  } catch (error) {
    window.destroy();
    throw error;
  }
  if (smoke) {
    const ready = await window.webContents.executeJavaScript(`new Promise(resolve => {
      let attempts = 0;
      const timer = setInterval(() => {
        const ready = typeof window.require === 'undefined' && (${address
          ? "Boolean(document.querySelector('form #pairing-code'))"
          : "document.body.innerText.includes('Vendor follow-up needs approval') && document.body.innerText.includes('Synthetic data only')"});
        if (ready || ++attempts >= 80) {
          clearInterval(timer);
          resolve(ready);
        }
      }, 100);
    })`);
    if (!ready) throw new Error('The expected page did not render in the isolated desktop window.');
    console.log('FinAgent desktop rendered ' + (address ? 'the pinned office setup' : 'the synthetic close board') + ' with Node integration disabled.');
    app.quit();
  }
}

async function openLauncher() {
  const pageUrl = 'finagent://launcher/';
  const assets = new Map([
    ['/', ['launcher.html', 'text/html; charset=utf-8']],
    ['/launcher.css', ['launcher.css', 'text/css; charset=utf-8']],
    ['/launcher.js', ['launcher.js', 'application/javascript; charset=utf-8']],
  ]);
  protocol.handle('finagent', async request => {
    const url = new URL(request.url);
    const asset = url.host === 'launcher' && request.method === 'GET' && assets.get(url.pathname);
    return asset
      ? new Response(await readFile(path.join(__dirname, asset[0])), {
        headers: { 'Content-Type': asset[1], 'X-Content-Type-Options': 'nosniff' },
      })
      : new Response(null, { status: 404 });
  });
  const launcher = new BrowserWindow({
    width: 680, height: 670, minWidth: 480, minHeight: 560, title: 'Join a FinAgent office', show: !smoke,
    webPreferences: {
      preload: path.join(__dirname, 'launcher-preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false,
    },
  });
  launcher.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  launcher.webContents.on('will-navigate', (event, url) => {
    if ((event.url || url) !== pageUrl) event.preventDefault();
  });
  if (smoke) launcher.webContents.on('render-process-gone', (_event, details) => {
    console.error('Launcher renderer stopped:', details.reason, details.exitCode);
  });
  let connecting = false;
  ipcMain.handle('finagent:join-office', async (event, origin, fingerprint) => {
    if (event.sender !== launcher.webContents || event.senderFrame?.url !== pageUrl || connecting) {
      return { error: 'This request did not come from the office launcher.' };
    }
    connecting = true;
    try {
      const address = privateOfficeOrigin(origin);
      const pin = validateCertificatePin(fingerprint);
      try {
        await openWorkspace({ address, pin });
      } catch {
        return { error: 'Could not connect. Check the office address, fingerprint and network connection.' };
      }
      setImmediate(() => { if (!launcher.isDestroyed()) launcher.close(); });
      return { ok: true };
    } catch (error) {
      return { error: error.message };
    } finally {
      connecting = false;
    }
  });
  launcher.once('closed', () => ipcMain.removeHandler('finagent:join-office'));
  await launcher.loadURL(pageUrl);
  if (smoke) {
    const ready = await launcher.webContents.executeJavaScript(
      "!!document.querySelector('#office-address') && typeof window.require === 'undefined' && typeof window.finagentOffice?.join === 'function'");
    if (!ready) throw new Error('The packaged office launcher did not initialize.');
    console.log('FinAgent packaged office launcher rendered with its restricted bridge.');
    app.quit();
  }
}

app.on('before-quit', () => {
  if (host?.connected) host.disconnect();
});
app.on('window-all-closed', () => app.quit());
app.whenReady().then(() => {
  const office = commandLineOffice();
  return !office && (app.isPackaged || process.argv.includes('--launcher')) ? openLauncher() : openWorkspace(office);
}).catch(error => {
  if (smoke) {
    console.error(error.message);
    if (host?.connected) host.disconnect();
    app.exit(1);
    return;
  }
  dialog.showErrorBox('Could not open FinAgent', error.message);
  app.quit();
});
