const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');

const { parseCsv, normalizeRows } = require('../ingest/parseFile');
const { openImportStore } = require('../stores/import-store');
const { python } = require('../ingest/import-processing');
const { recordsWithSource, reconciliationSummary } = require('./import-service');
const { OPEN_DEMO_TENANT, SEEDED_CSV_CLIENTS, FIXTURE_CLIENTS, createSimulatedMailbox, chooseScriptedDemoTool } = require('../config/open-demo');
const { ROOT, getDirsConfig } = require('../config/env');
const SEED_PERIOD = '2026-06';
const FIXTURE_PERIOD = '2026-03';
const FIXTURE_VENDOR = '07DDDDD3333D1Z2';
const FIXTURE_NAMES = ['AWAIT-1', 'DUP-1', 'TARGET-1'];

const PR_MAPPING = {
  invoice_number: 'invoice_number',
  vendor_gstin: 'vendor_gstin',
  vendor_name: 'vendor_name',
  invoice_date: 'invoice_date',
  taxable_value: 'taxable_value',
  cgst: 'cgst',
  sgst: 'sgst',
  igst: 'igst',
  total_itc_claimed: 'total_itc_claimed',
};

const FIXTURE_MAPPING = {
  invoice_number: 'Invoice',
  vendor_gstin: 'Vendor',
  taxable_value: 'Taxable',
  invoice_date: 'Date',
  total_itc_claimed: 'ITC',
};

function statementJson(client, invoices, note) {
  return JSON.stringify({
    gstin: client,
    fp: '032026',
    fixture_revision: note,
    b2b: [{
      ctin: FIXTURE_VENDOR,
      inv: invoices.map(inum => ({ inum, idt: '2026-03-10', txval: 1000, itc_available: 180 })),
    }],
  });
}

function hasSeededCases(caseDir, tenant) {
  const dbPath = path.join(caseDir, 'cases.sqlite');
  if (!fs.existsSync(dbPath)) return false;
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('SELECT COUNT(*) AS total FROM close_periods WHERE tenant = ?').get(tenant);
    return Number(row?.total || 0) >= FIXTURE_CLIENTS.length;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

async function seedCloseScenarios({ dataDir, importDir, caseDir, reviewDir, tenant }) {
  const saved = {
    AUTH_MODE: process.env.AUTH_MODE,
    ACCESS_USERS_JSON: process.env.ACCESS_USERS_JSON,
    DEMO_MODE: process.env.DEMO_MODE,
    VERCEL: process.env.VERCEL,
    BIGQUERY_PROJECT_ID: process.env.BIGQUERY_PROJECT_ID,
    BIGQUERY_CREDENTIALS: process.env.BIGQUERY_CREDENTIALS,
    DECISIONFORGE_DATA_DIR: process.env.DECISIONFORGE_DATA_DIR,
    DECISIONFORGE_IMPORT_DIR: process.env.DECISIONFORGE_IMPORT_DIR,
    DECISIONFORGE_CASE_DIR: process.env.DECISIONFORGE_CASE_DIR,
    DECISIONFORGE_REVIEW_DIR: process.env.DECISIONFORGE_REVIEW_DIR,
    DECISIONFORGE_TENANT: process.env.DECISIONFORGE_TENANT,
  };
  Object.assign(process.env, {
    AUTH_MODE: 'open',
    ACCESS_USERS_JSON: '',
    DEMO_MODE: 'false',
    VERCEL: '',
    BIGQUERY_PROJECT_ID: '',
    BIGQUERY_CREDENTIALS: '',
    DECISIONFORGE_DATA_DIR: dataDir,
    DECISIONFORGE_IMPORT_DIR: importDir,
    DECISIONFORGE_CASE_DIR: caseDir,
    DECISIONFORGE_REVIEW_DIR: reviewDir,
    DECISIONFORGE_TENANT: tenant,
  });

  const { createApp } = require('../app');
  const app = createApp({
    skipAutoSeed: true,
    fixturePlanner: true,
    caseMailbox: createSimulatedMailbox(tenant),
    chooseCaseTool: chooseScriptedDemoTool,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function request(route, payload, form) {
    const headers = payload ? { 'Content-Type': 'application/json' } : {};
    const response = await fetch(base + '/api' + route, {
      method: payload || form ? 'POST' : 'GET',
      headers,
      body: form || (payload ? JSON.stringify(payload) : undefined),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`Seed close request failed (${response.status}): ${body.error || route}`);
    return body;
  }

  async function ingest(client, kind, text, wait = false) {
    const form = new FormData();
    const pr = kind === 'pr';
    form.append('file', new Blob([text], { type: pr ? 'text/csv' : 'application/json' }), pr ? 'fixture.csv' : 'fixture.json');
    const staged = await request(`/${pr ? 'purchase-register' : 'gstr2b'}/upload?client_gstin=${client}`, null, form);
    const import_id = staged.import_id;
    await request('/purchase-register/ingest', {
      client_gstin: client,
      filing_period: FIXTURE_PERIOD,
      import_id,
      ...(pr && { mapping: FIXTURE_MAPPING }),
    });
    if (!wait) return null;
    for (let i = 0; i < 100; i++) {
      const job = await request(`/imports/${import_id}?client_gstin=${client}`);
      if (job.status === 'completed') return request(`/imports/${import_id}/results?client_gstin=${client}`);
      if (['failed', 'quarantined'].includes(job.status)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Seeded fixture import did not finish.');
  }

  try {
    for (const [index, gstin] of FIXTURE_CLIENTS.entries()) {
      await request('/close-periods', {
        client_gstin: gstin,
        filing_period: FIXTURE_PERIOD,
        owner_user_id: 'judge',
        reviewer_user_id: 'judge',
        due_date: `2026-04-1${index}`,
        expected_revision: 0,
      });
      const invoice = `${FIXTURE_NAMES[index]},${FIXTURE_VENDOR},1000,2026-03-10,180`;
      await ingest(gstin, 'pr', ['Invoice,Vendor,Taxable,Date,ITC', invoice, ...(index === 1 ? [invoice] : [])].join('\n'));
      if (!index) continue;
      const data = await ingest(gstin, 'gstr2b', statementJson(gstin, [index === 1 ? FIXTURE_NAMES[index] : 'OTHER-1'], 'initial'), true);
      const target = data.data.find(row => row.mismatch_type === (index === 1 ? 'DUPLICATE_CLAIM' : 'MISSING_IN_2B'));
      assert.ok(target);
      const opened = await request('/cases', { reconciliation_id: target.reconciliation_id });
      await request(`/cases/${opened.id}/investigate`, {});
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    app.locals.close?.();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function seedDemoWorkspace({
  dataDir = getDirsConfig().dataDir,
  importDir = getDirsConfig().importDir,
  caseDir = getDirsConfig().caseDir,
  reviewDir = getDirsConfig().reviewDir,
  tenant = OPEN_DEMO_TENANT,
  force = false,
  skipCloseBoard = false,
} = {}) {
  const store = openImportStore(importDir, tenant);
  let seededCsv = false;
  try {
    const existingRows = store.completedRows(SEEDED_CSV_CLIENTS);
    if (force || existingRows.length < 480) {
      const prPath = path.join(ROOT, 'data', 'purchase_register_500.csv');
      const b2bPath = path.join(ROOT, 'data', 'gstr2b_500.csv');
      const prTable = parseCsv(fs.readFileSync(prPath));
      const b2bRows = parse(fs.readFileSync(b2bPath), { columns: true, skip_empty_lines: true, trim: true });

      const clientCol = prTable.headers.indexOf('client_gstin');
      const prRowsByClient = new Map(SEEDED_CSV_CLIENTS.map(client => [client, []]));
      const ownerByInvoice = new Map();
      const vendorCol = prTable.headers.indexOf('vendor_gstin');
      const invCol = prTable.headers.indexOf('invoice_number');

      for (const row of prTable.rows) {
        const client = String(row[clientCol] || '').trim().toUpperCase();
        if (!prRowsByClient.has(client)) prRowsByClient.set(client, []);
        prRowsByClient.get(client).push(row);
        const key = `${String(row[vendorCol] || '').trim().toUpperCase()}::${String(row[invCol] || '').trim().toUpperCase()}`;
        ownerByInvoice.set(key, client);
      }

      const b2bByClient = new Map(SEEDED_CSV_CLIENTS.map(client => [client, []]));
      let unmatchedIndex = 0;
      for (const row of b2bRows) {
        const key = `${String(row.vendor_gstin || '').trim().toUpperCase()}::${String(row.invoice_number || '').trim().toUpperCase()}`;
        let client = ownerByInvoice.get(key);
        if (!client) {
          client = SEEDED_CSV_CLIENTS[unmatchedIndex % SEEDED_CSV_CLIENTS.length];
          unmatchedIndex += 1;
        }
        b2bByClient.get(client).push({
          source_row_number: b2bByClient.get(client).length + 1,
          vendor_gstin: String(row.vendor_gstin || '').trim().toUpperCase(),
          invoice_number: String(row.invoice_number || '').trim().toUpperCase(),
          invoice_date: String(row.invoice_date || '').trim(),
          taxable_value: Number(row.taxable_value) || 0,
          cgst: Number(row.cgst) || 0,
          sgst: Number(row.sgst) || 0,
          igst: Number(row.igst) || 0,
          itc_available: Number(row.itc_available) || 0,
          filing_period: String(row.filing_period || '').trim() || SEED_PERIOD,
        });
      }

      // Seed one historical quarantined statement receipt first so the Quarantine screen shows real pipeline history
      // without blocking current active reconciliation runs (which get a newer committed_at and version = 1).
      const firstClient = SEEDED_CSV_CLIENTS[0];
      const qIssue = {
        row: 1,
        invoice_number: 'STMT-MISSING-RECIPIENT',
        field: 'recipient_gstin',
        problem: 'Statement header lacked recipient GSTIN; quarantined before reconciliation.',
      };
      const qStage = store.stage(firstClient, 'gstr2b', {
        statement: { gstin: null, fp: '062026', b2b: [] },
        issues: [qIssue],
      }, 'gstr2b-json');
      store.commit(firstClient, qStage.id, [], {
        filing_period: SEED_PERIOD,
        quarantine_reason: qIssue.problem,
        summary: {
          sections: { B2B: { status: 'quarantined', totals: { row_count: 1 }, checks: {} } },
          warnings: [qIssue.problem],
        },
        issues: [qIssue],
      }, true);

      for (const client of SEEDED_CSV_CLIENTS) {
        const clientPrRows = prRowsByClient.get(client) || [];
        const clientB2bRows = b2bByClient.get(client) || [];
        if (!clientPrRows.length && !clientB2bRows.length) continue;

        const parsedPr = normalizeRows({ headers: prTable.headers, rows: clientPrRows }, PR_MAPPING);
        const prStage = store.stage(client, 'pr', { table: { headers: prTable.headers, row_count: clientPrRows.length } }, 'csv-pr');
        const prRecords = recordsWithSource('pr', prStage.id, client, parsedPr.records);
        store.commit(client, prStage.id, prRecords, {
          filing_period: SEED_PERIOD,
          mapping: PR_MAPPING,
          summary: parsedPr.summary,
          issues: parsedPr.issues,
          quality_flags: parsedPr.data_quality_flags,
        }, false);

        const b2bStage = store.stage(client, 'gstr2b', { statement: { gstin: client, fp: '062026' } }, 'csv-gstr2b');
        const b2bRecords = recordsWithSource('gstr2b', b2bStage.id, client, clientB2bRows);
        store.commit(client, b2bStage.id, b2bRecords, {
          filing_period: SEED_PERIOD,
          summary: {
            sections: { B2B: { status: 'parsed', totals: { row_count: b2bRecords.length }, checks: {} } },
            warnings: [],
          },
          issues: [],
          quality_flags: [],
        }, false);
      }

      const claimedJobs = [];
      let job;
      while ((job = store.claim())) {
        const records = JSON.parse(job.records);
        const counterpart = JSON.parse(job.counterpart);
        const input = job.kind === 'pr' ? { pr: records, gstr2b: counterpart } : { pr: counterpart, gstr2b: records };
        claimedJobs.push({ job, input });
      }
      if (claimedJobs.length) {
        const payload = claimedJobs.map(({ job: entry, input }) => ({ id: entry.id, ...input }));
        const resultsByJob = await python('reconcile-batch', '.json', JSON.stringify(payload));
        for (const { job: entry } of claimedJobs) {
          const rows = resultsByJob[entry.id] || [];
          store.finish(entry.id, entry.lease, { rows, summary: reconciliationSummary(rows) }, null);
        }
      }
      seededCsv = true;
    }
  } finally {
    store.close();
  }

  let seededClose = false;
  if (!skipCloseBoard && (force || !hasSeededCases(caseDir, tenant))) {
    await seedCloseScenarios({ dataDir, importDir, caseDir, reviewDir, tenant });
    seededClose = true;
  }

  return { seeded_csv: seededCsv, seeded_close_board: seededClose };
}

module.exports = { seedDemoWorkspace };
