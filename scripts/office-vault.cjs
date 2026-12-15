const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { backupLocalState, restoreLocalState, localStateFiles } = require('./local-state.cjs');

const magic = Buffer.from('FINAGENT-OFFICE-1\n', 'ascii');
const saltSize = 16;
const ivSize = 12;
const tagSize = 16;
const headerSize = magic.length + saltSize + ivSize;
const maxIndex = 65536;
const scrypt = promisify(crypto.scrypt);
const entries = new Set(['manifest.json', ...localStateFiles]);

async function keyFor(secret, salt) {
  if (typeof secret !== 'string' || secret.length < 14 || Buffer.byteLength(secret) > 1024) {
    throw new Error('Enter a backup passphrase of at least 14 characters and at most 1024 bytes.');
  }
  return scrypt(secret, salt, 32, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 });
}

async function inScratch(root, use) {
  const work = await fsp.mkdtemp(path.join(root, '.finagent-vault-'));
  try {
    return await use(work);
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

async function* payload(source, index) {
  const metadata = Buffer.from(JSON.stringify(index));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(metadata.length);
  yield length;
  yield metadata;
  for (const entry of index) yield* fs.createReadStream(path.join(source, entry.name));
}

async function backupOffice(destination, secret, env) {
  const salt = crypto.randomBytes(saltSize);
  const iv = crypto.randomBytes(ivSize);
  const key = await keyFor(secret, salt);
  try {
    return await inScratch(env.DECISIONFORGE_DATA_DIR, async work => {
      const source = path.join(work, 'snapshot');
      const result = await backupLocalState(source, env);
      const index = [];
      for (const name of ['manifest.json', ...result.files.map(entry => entry.path)]) {
        index.push({ name, size: (await fsp.stat(path.join(source, name))).size });
      }
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const header = Buffer.concat([magic, salt, iv]);
      cipher.setAAD(header);
      await fsp.writeFile(destination, header, { flag: 'wx', mode: 0o600 });
      try {
        await pipeline(Readable.from(payload(source, index)), cipher, fs.createWriteStream(destination, { flags: 'a' }));
        await fsp.appendFile(destination, cipher.getAuthTag());
        return result;
      } catch (error) {
        await fsp.unlink(destination);
        throw error;
      }
    });
  } finally {
    key.fill(0);
  }
}

async function readAt(file, size, offset) {
  const result = Buffer.alloc(size);
  const { bytesRead } = await file.read(result, 0, size, offset);
  if (bytesRead !== size) throw new Error('The backup ended before its contents were complete.');
  return result;
}

async function extractPayload(decrypted, directory) {
  const file = await fsp.open(decrypted, 'r');
  try {
    const documentSize = (await file.stat()).size;
    const indexLength = (await readAt(file, 4, 0)).readUInt32BE();
    if (indexLength < 2 || indexLength > maxIndex) throw new Error('Invalid office backup file index.');
    const index = JSON.parse((await readAt(file, indexLength, 4)).toString('utf8'));
    const allowed = new Set(entries);
    if (!Array.isArray(index) || !index.length || index.length > entries.size ||
        index[0]?.name !== 'manifest.json' || index.some(entry => !entry || !allowed.delete(entry.name) ||
          !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > documentSize) ||
        index.reduce((total, entry) => total + entry.size, 4 + indexLength) !== documentSize) {
      throw new Error('Invalid office backup file index.');
    }
    let position = 4 + indexLength;
    for (const entry of index) {
      const output = path.join(directory, entry.name);
      await fsp.mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
      if (!entry.size) await fsp.writeFile(output, '', { flag: 'wx', mode: 0o600 });
      else await pipeline(
        fs.createReadStream(decrypted, { start: position, end: position + entry.size - 1 }),
        fs.createWriteStream(output, { flags: 'wx', mode: 0o600 }));
      position += entry.size;
    }
  } finally {
    await file.close();
  }
}

async function publishRestoredState(source, destination, work) {
  const prepared = path.join(work, 'recovered');
  const result = await restoreLocalState(source, prepared);
  await fsp.mkdir(destination, { mode: 0o700 });
  try {
    for (const name of await fsp.readdir(prepared)) {
      await fsp.rename(path.join(prepared, name), path.join(destination, name));
    }
    return result;
  } catch (error) {
    await fsp.rm(destination, { recursive: true, force: true });
    throw error;
  }
}

async function restoreOffice(archive, destination, secret, scratchRoot) {
  const file = await fsp.open(archive, 'r');
  try {
    const { size } = await file.stat();
    if (size <= headerSize + tagSize) throw new Error('Invalid encrypted office backup.');
    const header = await readAt(file, headerSize, 0);
    if (!header.subarray(0, magic.length).equals(magic)) throw new Error('Unsupported encrypted office backup version.');
    const salt = header.subarray(magic.length, magic.length + saltSize);
    const iv = header.subarray(magic.length + saltSize);
    const tag = await readAt(file, tagSize, size - tagSize);
    const key = await keyFor(secret, salt);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      return await inScratch(scratchRoot, async work => {
        const decrypted = path.join(work, 'payload');
        try {
          await pipeline(file.createReadStream({ start: headerSize, end: size - tagSize - 1, autoClose: false }),
            decipher, fs.createWriteStream(decrypted, { flags: 'wx', mode: 0o600 }));
        } catch (error) {
          if (error.code && !error.code.startsWith('ERR_OSSL_')) throw error;
          throw new Error('Backup authentication failed. Check the passphrase and file integrity.', { cause: error });
        }
        const source = path.join(work, 'verified');
        await extractPayload(decrypted, source);
        return publishRestoredState(source, destination, work);
      });
    } finally {
      key.fill(0);
    }
  } finally {
    await file.close();
  }
}

module.exports = { backupOffice, restoreOffice };
