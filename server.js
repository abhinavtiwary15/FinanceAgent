const { createApp } = require('./server/app');
const { getAuthConfig, getRuntimeConfig } = require('./server/config/env');
const { createServer } = require('node:https');
const { readOfficeTls } = require('./server/auth/office-transport');

function installGracefulShutdown(listener, app, interval, exit = code => process.exit(code)) {
  let closing = false;
  function shutdown(exitCode) {
    if (closing) return;
    closing = true;
    process.removeListener('SIGTERM', shutdown);
    process.removeListener('SIGINT', shutdown);
    clearInterval(interval);
    const forceExit = setTimeout(() => {
      try { app.locals.close?.(); } catch { /* best-effort cleanup */ }
      exit(1);
    }, 10000);
    forceExit.unref();
    listener.close(() => {
      clearTimeout(forceExit);
      try {
        app.locals.close?.();
        exit(exitCode === 1 ? 1 : 0);
      } catch {
        exit(1);
      }
    });
    listener.closeIdleConnections?.();
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return shutdown;
}

const app = createApp();
app.locals.installGracefulShutdown = installGracefulShutdown;
function startServer() {
  const { port, bindHost: host } = getRuntimeConfig();
  const transport = getAuthConfig().officeTransport;
  let listener;
  if (transport) {
    const { fingerprint, expiresAt, ...tls } = readOfficeTls(transport);
    listener = createServer(tls, app).listen(Number(transport.address.port || 443), transport.address.hostname, () => {
      console.log('FinAgent office host: ' + transport.address.origin);
      console.log('Certificate SHA-256: ' + fingerprint);
      console.log('Certificate expires (UTC): ' + expiresAt);
    });
  } else {
    listener = app.listen(port, host, () => console.log(`FinAgent backend listening at ${host}:${listener.address().port}`));
  }
  const interval = setInterval(() => app.locals.caseOutreach.tick().catch(() => {
    console.warn('[case-outreach] Worker tick failed.');
  }), 5000);
  interval.unref();
  app.locals.shutdownServer = installGracefulShutdown(listener, app, interval);
  return listener;
}
app.locals.startServer = startServer;
if (require.main === module) startServer();

module.exports = app;
