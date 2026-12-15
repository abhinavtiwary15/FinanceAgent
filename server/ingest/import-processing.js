const { execFile } = require('node:child_process');
const { mkdtemp, readdir, stat, writeFile, unlink, rmdir } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { Worker } = require('node:worker_threads');
const { getPythonExecutable } = require('../config/env');

const exec = promisify(execFile);
const MAX_OUTPUT = 24 * 1024 * 1024;

class ImportError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function unwrap(response) {
  if (response.error) throw new ImportError(response.error, response.unavailable ? 503 : 400);
  return response.data;
}

async function python(action, suffix, contents) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'decisionforge-import-'));
  const file = path.join(temporary, 'input' + suffix);
  try {
    await writeFile(file, contents, { flag: 'wx', mode: 0o600 });
    let output;
    try {
      output = await exec(getPythonExecutable(),
        [path.resolve(__dirname, '../../pipeline/import_worker.py'), action, file], {
          encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: MAX_OUTPUT,
        });
    } catch (error) {
      if (error.code === 'ENOENT') throw new ImportError('Python import worker is unavailable.', 503);
      if (error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw new ImportError('The file exceeded the import worker time or output budget.', 422);
      }
      throw new ImportError('The file could not be processed by the import worker.', 422);
    }
    return unwrap(JSON.parse(output.stdout));
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(temporary).catch(() => {});
  }
}

function javascript(action, data, mapping) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, '../workers/import-worker.js'), {
      workerData: { action, data, mapping },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new ImportError('The file exceeded the import worker time budget.', 422));
    }, 15000);
    worker.once('message', response => {
      clearTimeout(timer);
      try {
        resolve(unwrap(response));
      } catch (error) {
        reject(error);
      }
    });
    worker.once('error', () => {
      clearTimeout(timer);
      reject(new ImportError('Import worker failed.', 422));
    });
    worker.once('exit', () => {
      clearTimeout(timer);
      reject(new ImportError('Import worker exited without an output.', 422));
    });
  });
}

async function pruneWorkerFiles(root = os.tmpdir(), now = Date.now()) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('decisionforge-import-')) continue;
    const directory = path.join(root, entry.name);
    try {
      const info = await stat(directory);
      if (now - info.mtimeMs < 30 * 60 * 1000) continue;
      for (const file of await readdir(directory)) {
        if (/^input\.(json|xlsx|xls|xml)$/.test(file)) await unlink(path.join(directory, file));
      }
      await rmdir(directory);
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  }
}

module.exports = { ImportError, javascript, python, pruneWorkerFiles };
