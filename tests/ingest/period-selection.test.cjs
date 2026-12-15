const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { openImportStore } = require('../../server/stores/import-store');
const client = '29BBBBB1111B2Z6';

test('N01 selects matching period over newest and waits for a missing period', () => {
  const store = openImportStore(fs.mkdtempSync(path.join(os.tmpdir(), 'df-period-')), 'firm');
  try {
    function commit(kind, month) {
      const staged = store.stage(client, kind, {}, null);
      return store.commit(client, staged.id, [{
        invoice_date: month + '-01', ...(kind === 'gstr2b' ? { filing_period: month } : {}),
      }], { filing_period: month }, false);
    }
    const march = commit('gstr2b', '2026-03');
    commit('gstr2b', '2026-04');
    const matching = commit('pr', '2026-03');
    const waiting = commit('pr', '2026-05');
    console.log('March chooses March:', matching.counterpart_id === march.id, '| May before statement:', waiting.status);
    assert.equal(matching.counterpart_id, march.id);
    assert.equal(waiting.status, 'awaiting_counterpart');
    const may = commit('gstr2b', '2026-05');
    assert.equal(may.counterpart_id, waiting.id);
    assert.equal(store.reconciliationFor(waiting).id, may.id);
  } finally { store.close(); }
});
