const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDemoMode, isVercel } = require('../config/env');

function sanitizeClientName(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || fallback;
}

function createClientRegistryStore({ dataDir, getBigQueryClient, readQuery, tableName, scope, paramsFor, fixtures }) {
  const registryFile = path.join(dataDir, 'client_registry.json');
  let registryQueue = Promise.resolve();

  function getRegisteredClientsLocal() {
    try {
      if (fs.existsSync(registryFile)) {
        const rows = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
        return Array.isArray(rows) ? rows.filter(r => r && r.client_gstin) : [];
      }
    } catch {
      console.warn('Failed to read client_registry.json:');
    }
    return [];
  }

  async function withRegistryLock(action) {
    const run = registryQueue.then(async () => {
      const dir = path.dirname(registryFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const lockFile = registryFile + '.lock';
      const deadline = Date.now() + 3000;
      let fd;
      while (fd === undefined) {
        try {
          fd = fs.openSync(lockFile, 'wx', 0o600);
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
          try {
            const stat = fs.statSync(lockFile);
            if (Date.now() - stat.mtimeMs > 10_000) fs.unlinkSync(lockFile);
          } catch { /* lock already released */ }
          if (Date.now() >= deadline) throw new Error('Timed out acquiring client registry lock.', { cause: err });
          await new Promise(resolve => setTimeout(resolve, 15));
        }
      }
      try {
        return await action();
      } finally {
        try { fs.closeSync(fd); } catch { /* ignore */ }
        try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
      }
    });
    registryQueue = run.catch(() => {});
    return run;
  }

  async function getRegisteredClients(req) {
    let bqRows = [];
    const bq = getBigQueryClient();
    if (bq) {
      try {
        const [rows] = await readQuery(bq, {
          query: `SELECT client_gstin, client_name, createdAt FROM ${tableName('client_registry')} WHERE ${scope}`,
          params: paramsFor(req),
        });
        bqRows = fixtures(req, rows || []);
      } catch {
        console.warn('[client_registry] BQ read failed:');
      }
    }

    const localRows = getRegisteredClientsLocal()
      .filter(row => (!row.tenant || row.tenant === req.auth.tenant) && req.auth.clients.includes(row.client_gstin))
      .map(({ tenant: _tenant, ...row }) => row);
    const existingGstins = new Set(bqRows.map(c => c.client_gstin));
    const merged = [...bqRows];
    localRows.forEach(l => {
      if (!existingGstins.has(l.client_gstin)) merged.push(l);
    });
    return merged;
  }

  async function saveRegisteredClient(newEntry) {
    if (isVercel() || isDemoMode()) {
      throw new Error('Client onboarding is unavailable in this deployment.');
    }

    return withRegistryLock(() => {
      const registered = getRegisteredClientsLocal();
      if (registered.some(c => c.client_gstin === newEntry.client_gstin && (!c.tenant || c.tenant === newEntry.tenant))) {
        return { conflict: true };
      }
      registered.push(newEntry);
      const tmp = `${registryFile}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(tmp, JSON.stringify(registered, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, registryFile);
      } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw new Error('Failed to save client locally.', { cause: err });
      }
      return { success: true };
    });
  }

  async function clearRegisteredClients() {
    await withRegistryLock(() => {
      if (fs.existsSync(registryFile)) fs.unlinkSync(registryFile);
    });
  }

  return {
    sanitizeClientName,
    getRegisteredClients,
    saveRegisteredClient,
    clearRegisteredClients,
  };
}

module.exports = { createClientRegistryStore, sanitizeClientName };
