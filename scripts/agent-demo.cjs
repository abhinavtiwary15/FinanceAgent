const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/app');
const { chooseScriptedDemoTool } = require('../server/config/open-demo');
const { seedDemoWorkspace } = require('../server/services/seed-demo');

const clients = [
  { client_gstin: '29AAAAA0000A1Z5', client_name: 'Fixture · Awaiting statement' },
  { client_gstin: '27BBBBB1111B1Z4', client_name: 'Fixture · Duplicate review' },
  { client_gstin: '09CCCCC2222C1Z3', client_name: 'Fixture · Supplier investigation' },
];
const vendor = '07DDDDD3333D1Z2';
const period = '2026-03';
const recipient = 'vendor@example.test';
const names = ['AWAIT-1', 'DUP-1', 'TARGET-1'];
const mapping = { invoice_number: 'Invoice', vendor_gstin: 'Vendor', taxable_value: 'Taxable',
  invoice_date: 'Date', total_itc_claimed: 'ITC' };

function statement(client, invoices, note) {
  return JSON.stringify({ gstin: client, fp: '032026', fixture_revision: note,
    b2b: [{ ctin: vendor, inv: invoices.map(inum => ({ inum, idt: '2026-03-10', txval: 1000, itc_available: 180 })) }] });
}

async function runWorker({ directory, generation }) {
  const firm = 'public-demo';
  Object.assign(process.env, {
    VERCEL: '', DEMO_MODE: 'false', AUTH_MODE: 'open', ACCESS_USERS_JSON: '',
    DECISIONFORGE_SERVE_WEB: 'true', DECISIONFORGE_TENANT: firm,
    DECISIONFORGE_DATA_DIR: directory, DECISIONFORGE_CASE_DIR: '', DECISIONFORGE_IMPORT_DIR: '', DECISIONFORGE_REVIEW_DIR: '',
    DECISIONFORGE_INTAKE_ORIGIN: '', CASE_GMAIL_ACCESS_TOKEN: '', CASE_GMAIL_REFRESH_TOKEN: '',
    CORS_ORIGIN: '', GEMINI_API_KEY: '', BIGQUERY_CREDENTIALS: 'disabled-for-synthetic-demo',
  });
  let clock = Date.now();
  let replied = false;
  let stage = 'initial';
  let busy = false;
  let targetId;
  let sent = [];
  const checkpoint = path.join(directory, 'fixture-state.json');
  if (generation > 1) {
    const saved = JSON.parse(await fs.readFile(checkpoint, 'utf8'));
    ({ clock, replied, stage, sent } = saved);
    targetId = saved.target_reconciliation_id;
  }
  const mailbox = {
    allows: (tenant, address) => tenant === firm && address === recipient,
    async send(job) {
      sent.push({ kind: job.kind, sent_at: clock });
      return { id: 'fixture-' + job.kind + '-' + sent.length, threadId: 'fixture-thread' };
    },
    async findReply(job) {
      return replied && job.first_thread === 'fixture-thread' ? 'fixture-supplier-reply' : null;
    },
  };
  const state = () => ({ clock, replied, stage, sent: [...sent], target_reconciliation_id: targetId, recipient,
    worker_generation: generation });
  async function saveState() {
    const next = path.join(directory, 'fixture-state.next.json');
    await fs.writeFile(next, JSON.stringify(state()), { mode: 0o600 });
    await fs.rename(next, checkpoint);
  }
  const sandbox = {
    clients, state,
    async act(action) {
      if (busy) throw new Error('A fixture action is already running.');
      if (!targetId) throw new Error('The synthetic data is still loading.');
      busy = true;
      try {
        if (action === 'tick') clock += 1000;
        else if (action === 'reply') {
          if (!sent.some(message => message.kind === 'first')) throw new Error('Approve and process the first email before recording a reply.');
          replied = true;
          clock += 60_000;
        } else if (action === 'unchanged' || action === 'corrected') {
          if (!replied) throw new Error('Record the fixture supplier reply before loading replacement statements.');
          if (stage === 'corrected' || (action === 'corrected' && stage !== 'unchanged')) {
            throw new Error('Load the unchanged statement first, followed by the corrected statement.');
          }
          const scope = clients[2].client_gstin;
          const invoices = action === 'corrected' ? ['OTHER-1', names[2]] : ['OTHER-1'];
          await ingest(scope, 'gstr2b', statement(scope, invoices, action), true);
          stage = action;
          clock += 300_100;
        } else if (action === 'advance') clock += 600_000;
        else throw new Error('Unknown fixture action.');
        await app.locals.caseOutreach.tick();
        await saveState();
      } finally {
        busy = false;
      }
    },
  };
  const app = createApp({ agentSandbox: sandbox, caseMailbox: mailbox, caseNow: () => clock,
    chooseCaseTool: chooseScriptedDemoTool });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function request(route, payload, form) {
    const headers = {};
    if (payload) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + '/api' + route, {
      method: payload || form ? 'POST' : 'GET', headers, body: form || (payload ? JSON.stringify(payload) : undefined),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(`Fixture request failed (${response.status}): ${result.error || route}`);
    return result;
  }

  async function ingest(client, kind, text, wait = false) {
    const form = new FormData();
    const pr = kind === 'pr';
    form.append('file', new Blob([text], { type: pr ? 'text/csv' : 'application/json' }), pr ? 'fixture.csv' : 'fixture.json');
    const staged = await request(`/${pr ? 'purchase-register' : 'gstr2b'}/upload?client_gstin=${client}`, null, form);
    const import_id = staged.import_id;
    await request('/purchase-register/ingest', { client_gstin: client, filing_period: period, import_id, ...(pr && { mapping }) });
    if (!wait) return null;
    for (let i = 0; i < 100; i++) {
      const job = await request(`/imports/${import_id}?client_gstin=${client}`);
      if (job.status === 'completed') return request(`/imports/${import_id}/results?client_gstin=${client}`);
      if (['failed', 'quarantined'].includes(job.status)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Synthetic import did not reconcile.');
  }

  try {
    if (generation === 1) {
      await seedDemoWorkspace({ dataDir: directory, tenant: firm, skipCloseBoard: true });
    }
    for (const [index, client] of (generation === 1 ? clients : []).entries()) {
      const gstin = client.client_gstin;
      await request('/close-periods', { client_gstin: gstin, filing_period: period, owner_user_id: 'judge',
        reviewer_user_id: 'judge', due_date: `2026-04-1${index}`, expected_revision: 0 });
      const invoice = `${names[index]},${vendor},1000,2026-03-10,180`;
      await ingest(gstin, 'pr', ['Invoice,Vendor,Taxable,Date,ITC', invoice, ...(index === 1 ? [invoice] : [])].join('\n'));
      if (!index) continue;
      const data = await ingest(gstin, 'gstr2b', statement(gstin, [index === 1 ? names[index] : 'OTHER-1'], 'initial'), true);
      const target = data.data.find(row => row.mismatch_type === (index === 1 ? 'DUPLICATE_CLAIM' : 'MISSING_IN_2B'));
      assert.ok(target);
      const opened = await request('/cases', { reconciliation_id: target.reconciliation_id });
      await request(`/cases/${opened.id}/investigate`, {});
      if (index === 2) targetId = target.reconciliation_id;
    }
    if (generation === 1) {
      const board = await request('/close-periods');
      assert.equal(board.data.length, 3);
      assert.equal(board.data[0].inputs.blocker, 'Missing GSTR-2B statement');
      assert.equal(board.data[1].cases[0].blocker, 'Internal preparer review');
      assert.equal(board.data[2].cases[0].blocker, 'Vendor follow-up needs approval');
      await saveState();
      console.log('Synthetic demo data verified: missing statement | duplicate review | supplier investigation');
    }
    process.send({ port: server.address().port });
  } catch (error) {
    await new Promise(resolve => server.close(resolve));
    throw error;
  }
}

async function run() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'decisionforge-agent-demo-'));
  let generation = 0;
  let worker;
  let port;
  let restarting = false;
  let resetWindow = 0;
  let resetCount = 0;

  async function startWorker() {
    worker = fork(__filename, ['--worker'], { windowsHide: true });
    const ready = Promise.race([
      once(worker, 'message', { signal: AbortSignal.timeout(12000) }),
      once(worker, 'exit').then(([code]) => { throw new Error('Synthetic worker exited during startup: ' + code); }),
    ]);
    worker.send({ directory, generation: ++generation });
    [{ port }] = await ready;
  }

  async function stopWorker() {
    if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
    const exited = once(worker, 'exit');
    worker.kill();
    await exited;
  }

  const desktop = process.connected === true;
  const server = http.createServer(async (req, res) => {
    const respond = (status, body) => res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    }).end(JSON.stringify(body));
    const origin = 'http://127.0.0.1:' + server.address().port;
    if (desktop && (req.headers.host !== new URL(origin).host ||
        (req.headers.origin && req.headers.origin !== origin))) {
      return respond(403, { error: 'This workspace only accepts requests from its local origin.' });
    }
    if (req.method === 'POST' && (req.url === '/api/v1/agent-sandbox/restart' || req.url === '/api/agent-sandbox/restart')) {
      if (req.headers.origin && req.headers.origin !== origin) {
        return respond(403, { error: 'Cross-origin demo restart is not allowed.' });
      }
      if (restarting) return respond(409, { error: 'The demo worker is already restarting.' });
      restarting = true;
      try {
        await stopWorker();
        await startWorker();
        const response = await fetch('http://127.0.0.1:' + port + '/api/agent-sandbox/tick', {
          method: 'POST', signal: AbortSignal.timeout(10000),
        });
        return respond(response.status, await response.json());
      } catch {
        return respond(503, { error: 'Could not resume the demo worker.' });
      } finally {
        restarting = false;
      }
    }
    if (req.method === 'POST' && (req.url === '/api/v1/demo/reset' || req.url === '/api/demo/reset')) {
      if (req.headers.origin && req.headers.origin !== origin) {
        return respond(403, { error: 'Cross-origin demo reset is not allowed.' });
      }
      const now = Date.now();
      if (now - resetWindow >= 60_000) {
        resetWindow = now;
        resetCount = 0;
      }
      if (++resetCount > 5) {
        return res.writeHead(429, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Retry-After': String(Math.max(1, Math.ceil((resetWindow + 60_000 - now) / 1000))),
        }).end(JSON.stringify({ error: 'Too many demo reset requests. Try again shortly.', code: 'RATE_LIMITED' }));
      }
      if (restarting) return respond(409, { error: 'The demo worker is already resetting.' });
      restarting = true;
      try {
        await stopWorker();
        const entries = await fs.readdir(directory);
        await Promise.all(entries.map(name => fs.rm(path.join(directory, name), { recursive: true, force: true })));
        generation = 0;
        await startWorker();
        return respond(200, { status: 'reset', tenant: 'public-demo' });
      } catch {
        return respond(503, { error: 'Could not reset the demo worker.' });
      } finally {
        restarting = false;
      }
    }
    const upstream = http.request({
      hostname: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers,
    }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(503).end();
    });
    req.on('aborted', () => upstream.destroy());
    req.pipe(upstream);
  });

  async function closeDesktopWorkspace() {
    server.close();
    server.closeAllConnections();
    try {
      await stopWorker();
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
      process.exit(0);
    } catch (error) {
      console.error('Could not clean up the temporary desktop workspace:', error.code || 'UNKNOWN');
      process.exit(1);
    }
  }

  if (desktop) process.once('disconnect', closeDesktopWorkspace);
  try {
    await startWorker();
    if (process.argv.includes('--smoke')) {
      await stopWorker();
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
      return;
    }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (desktop) process.send({ samplePort: server.address().port });
    console.log(`Open http://127.0.0.1:${server.address().port}/#/close`);
    console.log('Open demo mode active (no token required).');
    console.log(`Synthetic state directory: ${directory}`);
  } catch (error) {
    await stopWorker();
    if (desktop) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

function fail(error) {
  console.error(error.message);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}

if (process.argv.includes('--worker') && process.connected) {
  process.once('disconnect', () => process.exit());
  process.once('message', config => runWorker(config).catch(fail));
} else run().catch(fail);
