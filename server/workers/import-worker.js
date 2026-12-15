const { parentPort, workerData } = require('node:worker_threads');
const { parseCsv, normalizeRows } = require('../ingest/parseFile');

try {
  const { action, data, mapping } = workerData;
  const result = action === 'csv' ? parseCsv(data) : normalizeRows(data, mapping);
  parentPort.postMessage({ data: result });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
