const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parse } = require('csv-parse/sync');
const fixtureManifest = require('./check-data-fixtures.json');
const generatedManifest = require('./public-export-fixtures.json');

const root = path.resolve(__dirname, '..');
const headers = {
  purchase_register: 'invoice_id,vendor_gstin,vendor_name,invoice_date,invoice_number,taxable_value,cgst,sgst,igst,total_itc_claimed,client_gstin',
  gstr2b: 'gstr2b_id,vendor_gstin,invoice_number,invoice_date,taxable_value,cgst,sgst,igst,itc_available,filing_period',
  benchmark_results: 'Scale,Backend,Time (s)',
};
const datasets = {
  'purchase_register_500.csv': 485,
  'purchase_register_5000.csv': 4956,
  'purchase_register_50000.csv': 49519,
  'gstr2b_500.csv': 453,
  'gstr2b_5000.csv': 4516,
  'gstr2b_50000.csv': 44914,
  'benchmark_results.csv': 6,
};

function validateCsv(file, name = path.basename(file), generated = false) {
  const generatedEntry = generated ? generatedManifest.files[name] : undefined;
  const expected = generatedEntry?.rows ?? datasets[name];
  if (!Object.hasOwn(datasets, name)) throw new Error('Dataset has no expected schema or row count.');
  let records;
  try {
    const bytes = fs.readFileSync(file);
    if (generatedEntry && (bytes.length !== generatedEntry.bytes ||
        createHash('sha256').update(bytes).digest('hex') !== generatedEntry.sha256)) {
      throw new Error('Generated CSV SHA-256 or byte count mismatch.');
    }
    records = parse(bytes, { bom: true });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Expected dataset is missing.', { cause: error });
    if (!error.code) throw error;
    throw new Error('CSV parse error ' + (error.code ?? 'unknown') + (error.lines ? ' at line ' + error.lines : '') + '.', { cause: error });
  }
  const [header, ...rows] = records;
  const kind = name.replace(/_\d+\.csv$|\.csv$/g, '');
  const generatedColumns = kind === 'gstr2b' ? ',recipient_gstin,source_row_number' : ',source_row_number';
  const accepted = generatedEntry ? [headers[kind] + generatedColumns] :
    kind === 'benchmark_results' ? [headers[kind], headers[kind] + ',Provenance'] : [headers[kind]];
  if (!accepted.includes(header?.join(','))) throw new Error('Header mismatch. Expected ' + accepted.join(' or ') + '.');
  if (rows.length !== expected) throw new Error('Expected ' + expected + ' rows, observed ' + rows.length + '.');
  if (kind === 'benchmark_results') {
    const pairs = new Set();
    for (const [scale, backend, seconds, provenance] of rows) {
      const id = scale + ':' + backend;
      if (!['500', '5000', '50000'].includes(scale) || !['pandas', 'cudf'].includes(backend) ||
          !seconds.trim() || !Number.isFinite(Number(seconds)) || Number(seconds) <= 0 || pairs.has(id) ||
          (header.length === 4 && !['pipeline-run', 'unverified'].includes(provenance))) {
        throw new Error('Expected one positive result per scale/backend with valid provenance if present.');
      }
      pairs.add(id);
    }
  }
  return rows.length + ' rows, header matches' + (generatedEntry ? ', SHA-256 matches' : '');
}

function listFiles(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return listFiles(path.join(dir, entry.name), name + '/');
    return [name];
  }).sort();
}

function verifyHash(directory, name, expected, normalizeLf = false) {
  const file = path.join(directory, name);
  if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular file.');
  const bytes = fs.readFileSync(file);
  if (!normalizeLf && bytes.includes(13)) throw new Error('Expected the manifest LF bytes; found carriage returns.');
  const contents = normalizeLf ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes;
  const actual = createHash('sha256').update(contents).digest('hex');
  if (actual !== expected.toLowerCase()) throw new Error('SHA-256 mismatch.');
  return 'SHA-256 matches' + (normalizeLf ? ' (LF-normalized fixture)' : ' (raw LF bytes)');
}

function acceptanceManifest(directory) {
  const entries = Object.create(null);
  for (const line of fs.readFileSync(path.join(directory, 'SHA256SUMS.txt'), 'utf8').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64}) {2}([a-z0-9][a-z0-9._-]*)$/i.exec(line);
    if (!match || Object.hasOwn(entries, match[2]) || match[2] === 'SHA256SUMS.txt') {
      throw new Error('Malformed or duplicate acceptance-kit manifest entry.');
    }
    entries[match[2]] = match[1];
  }
  if (!Object.keys(entries).length) throw new Error('Acceptance-kit manifest is empty.');
  return entries;
}

function childEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|VIRTUAL_ENV|NODE_PATH|DECISIONFORGE_PYTHON)$/i.test(key)));
}

function runLocal(command, args, env) {
  const run = spawnSync(command, args, {
    cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024,
  });
  if (run.error) throw new Error('Local subprocess could not complete (' + (run.error.code || 'unknown') + ').');
  if (run.status !== 0) {
    const last = (run.stderr || '').trim().split(/\r?\n/).at(-1) ?? '';
    const detail = last.match(/(does not match the expected CSV header|contains a malformed CSV record at row \d+)/)?.[0];
    throw new Error('Local subprocess exited ' + run.status + (detail ? ', input ' + detail : '') + '.');
  }
  return run.stdout;
}

function checkSeed() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'finagent-check-data-'));
  try {
    const env = { ...childEnv(), DECISIONFORGE_DATA_DIR: scratch, GEMINI_API_KEY: '',
      AUTH_MODE: 'open', DEMO_MODE: 'false', VERCEL: '' };
    const out = runLocal(process.execPath, ['scripts/seed-demo.cjs', '--force'], env);
    const summary = out.match(/Seeded public-demo workspace: (\{[^\r\n]+\})/);
    if (!summary) throw new Error('Seeder did not report completion.');
    const result = JSON.parse(summary[1]);
    if (!result.seeded_csv || !result.seeded_close_board) throw new Error('Seed result did not include both fixture groups.');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(scratch, 'local-cases', 'cases.sqlite'), { readOnly: true });
    try {
      const periods = db.prepare('SELECT COUNT(*) AS count FROM close_periods').get().count;
      if (periods < 1) throw new Error('No close periods persisted after seeding.');
      return 'real import/reconciliation seed completed in temp; ' + periods + ' close periods persisted';
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--public-export')) {
    console.error('Usage: node scripts/check-data.cjs [--public-export]');
    return 1;
  }
  const generated = args.length === 1;
  let failed = 0;
  function item(name, fix, check) {
    try {
      console.log('PASS ' + name + ' - ' + check());
    } catch (error) {
      failed++;
      // OS errors may include full paths. Report only the error code.
      const reason = error.code ? 'File or runtime error ' + error.code + '.' : error.message;
      console.log('FAIL ' + name + ' - ' + reason + ' Fix: ' + fix);
    }
  }
  function inventory(name, directory, expected) {
    item(name + ' inventory', 'Restore missing files or review and update the manifest.', () => {
      const actual = listFiles(directory).filter(file => name !== 'data CSV' || file.endsWith('.csv'));
      const missing = expected.filter(file => !actual.includes(file));
      const extra = actual.filter(file => !expected.includes(file));
      if (missing.length || extra.length) throw new Error('Missing ' + missing.length + ', unexpected ' + extra.length + ' files.');
      return actual.length + ' expected files';
    });
  }

  const data = path.join(root, 'data');
  inventory('data CSV', data, Object.keys(datasets));
  for (const name of Object.keys(datasets)) {
    item('data/' + name, 'Restore the expected CSV or revalidate its schema and counts.', () => validateCsv(path.join(data, name), name, generated));
  }
  const kit = path.join(root, 'docs/acceptance-kit');
  let knownKit;
  item('docs/acceptance-kit/SHA256SUMS.txt', 'Restore or regenerate the reviewed acceptance manifest.', () => {
    knownKit = acceptanceManifest(kit);
    return Object.keys(knownKit).length + ' listed files';
  });
  if (knownKit) {
    inventory('acceptance kit', kit, ['SHA256SUMS.txt', ...Object.keys(knownKit)]);
    for (const [name, sha] of Object.entries(knownKit)) {
      item('docs/acceptance-kit/' + name, 'Restore the manifest LF bytes or regenerate the reviewed acceptance kit.',
        () => verifyHash(kit, name, sha));
    }
  }
  const fixtures = path.join(root, 'tests/fixtures');
  inventory('test fixture', fixtures, Object.keys(fixtureManifest));
  for (const [name, sha] of Object.entries(fixtureManifest)) {
    item('tests/fixtures/' + name, 'Restore the synthetic fixture or review and update its fixture digest.',
      () => verifyHash(fixtures, name, sha, true));
  }

  item('open-demo seed', 'Check the seed fixture, local Python requirements and temp access.', checkSeed);
  const python = require('../server/config/env').getPythonExecutable();
  for (const scale of [500, 5000, 50000]) {
    item('BigQuery loader dry-run ' + scale, 'Restore the CSV schema and install a supported local Python.', () => {
      const out = runLocal(python, ['pipeline/load_bq_data.py', '--project', 'synthetic-validation',
        '--dataset', 'local_dry_run', '--pr', 'data/purchase_register_' + scale + '.csv',
        '--gstr2b', 'data/gstr2b_' + scale + '.csv'], childEnv());
      if (!out.includes('No load jobs submitted.')) throw new Error('Loader did not confirm offline validation.');
      return out.trim().replace(/\r?\n/g, ' ');
    });
  }
  console.log('Dataset check: ' + failed + ' failures.');
  return failed ? 1 : 0;
}

if (require.main === module) process.exitCode = main();
module.exports = { validateCsv };
