const { createHash } = require('node:crypto');
const { realpathSync } = require('node:fs');
const net = require('node:net');
const { once } = require('node:events');

function officeLockAddress(directory) {
  const canonical = realpathSync(directory);
  const key = createHash('sha256').update(process.platform === 'win32' ? canonical.toLowerCase() : canonical)
    .digest('hex').slice(0, 32);
  if (process.platform === 'win32') return '\\\\.\\pipe\\finagent-office-' + key;
  if (process.platform === 'linux') return '\0finagent-office-' + key;
  throw new Error('The office host process lock is supported on Windows and Linux.');
}

async function reserveOffice(directory) {
  const server = net.createServer(socket => socket.destroy());
  try {
    server.listen(officeLockAddress(directory));
    await once(server, 'listening');
    return () => server.close();
  } catch (error) {
    if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
      throw new Error('This office directory is in use or its process lock is unavailable. Stop the host before backing up.', { cause: error });
    }
    throw error;
  }
}

async function officeIsReserved(directory) {
  const socket = net.createConnection(officeLockAddress(directory));
  try {
    socket.setTimeout(1500, () => socket.destroy(new Error('The office process lock did not respond.')));
    await once(socket, 'connect');
    return true;
  } catch (error) {
    if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) return false;
    throw error;
  } finally {
    socket.destroy();
  }
}

module.exports = { reserveOffice, officeIsReserved };
