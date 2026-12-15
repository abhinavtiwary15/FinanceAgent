const { existsSync } = require('node:fs');
const path = require('node:path');
const { isVercel } = require('../config/env');

function startImportRunner({ directory, tenant, getStore, hasStore, evidenceReady, python, reconciliationSummary, pruneWorkerFiles }) {
  let running = false;

  async function runQueued() {
    if (!hasStore() || running) return;
    const store = getStore();
    running = true;
    try {
      let job;
      while ((job = store.claim())) {
        let saved;
        try {
          if (!job.counterpart) throw new Error('The committed counterpart could not be found.');
          const records = JSON.parse(job.records);
          const counterpart = JSON.parse(job.counterpart);
          const input = job.kind === 'pr' ? { pr: records, gstr2b: counterpart } : { pr: counterpart, gstr2b: records };
          const rows = await python('reconcile', '.json', JSON.stringify(input));
          saved = store.finish(job.id, job.lease, { rows, summary: reconciliationSummary(rows) }, null);
        } catch {
          store.finish(job.id, job.lease, null, 'Reconciliation failed. The input remains durably stored.');
        }
        if (saved) {
          try {
            evidenceReady(tenant, job.client, job.filing_period);
          } catch {
            console.warn('[imports] Could not wake the case worker after reconciliation.');
          }
        }
      }
    } catch (error) {
      console.warn('[imports] Reconciliation queue processing failed:', error.message);
    } finally {
      running = false;
    }
  }

  if (!isVercel()) {
    const cleanWorkerFiles = () => pruneWorkerFiles().catch(error =>
      console.warn('[imports] Could not clean worker files:', error.message));
    void cleanWorkerFiles();
    setInterval(cleanWorkerFiles, 5 * 60 * 1000).unref();
  }

  if (!isVercel() && existsSync(path.join(directory, 'imports.sqlite'))) {
    try {
      getStore();
      setImmediate(runQueued);
    } catch (error) {
      console.warn('[imports] Could not open the existing local import store:', error.message);
    }
  }

  const timer = setInterval(() => {
    if (!hasStore() || isVercel()) return;
    try {
      getStore().prune();
      runQueued();
    } catch (error) {
      console.warn('[imports] Cleanup failed:', error.message);
    }
  }, 5000);
  timer.unref();

  return {
    runQueued,
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = { startImportRunner };
