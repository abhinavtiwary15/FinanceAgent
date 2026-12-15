import React, { useEffect, useState } from 'react';
import { api } from '../../shared/api';
import { WorkspaceHeader } from '../../shared/FinancialView';
import { useScopedData } from '../../shared/useScopedData';
import { useAppData } from '../../shared/AppDataContext';
import { downloadFile } from '../reports/exports.mjs';

const FIELDS = [
  ['invoice_number', 'Invoice number', ['invoiceno', 'billnumber', 'billno']],
  ['vendor_gstin', 'Vendor GSTIN', ['suppliergstin', 'gstinofsupplier', 'gstin', 'partygstin']],
  ['taxable_value', 'Taxable value', ['taxableamt', 'taxableamount', 'taxval']],
  ['invoice_date', 'Invoice date', ['date', 'billdate']],
  ['vendor_name', 'Vendor name', ['suppliername', 'tradename', 'partyname']],
  ['cgst', 'CGST', ['cgstamt']],
  ['sgst', 'SGST', ['sgstamt']],
  ['igst', 'IGST', ['igstamt']],
  ['total_itc_claimed', 'Total ITC claimed', ['totalitc', 'itcclaimed', 'totalclaimed']],
];
const REQUIRED = FIELDS.slice(0, 3);
const PENDING = new Set(['queued', 'reconciling']);
const STATUS = {
  staged: 'Staged for review. Rows have not been committed.',
  awaiting_counterpart: 'Rows stored locally. Upload the matching statement or register to run reconciliation.',
  queued: 'Rows stored locally. Reconciliation is queued.',
  reconciling: 'Rows stored locally. Reconciliation is running.',
  completed: 'Rows stored locally and reconciled.',
  quarantined: 'Quarantined. No rows from this import were used for reconciliation.',
  failed: 'Rows stored locally. Reconciliation failed.',
  expired: 'The uncommitted upload expired. Ask the CA for a new upload link.',
};
const inputClass = 'ws-field';
const buttonClass = 'df-button df-button-secondary';

function suggestMapping(columns) {
  const compact = value => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return Object.fromEntries(FIELDS.map(([key, , aliases]) =>
    [key, columns.find(column => [compact(key), ...aliases].includes(compact(column))) || '']));
}

function SectionSummary({ summary }) {
  if (!summary) return null;
  const b2b = summary.sections.B2B;
  return (
    <div className="space-y-2">
      <p>B2B invoices parsed: {b2b.totals.row_count}</p>
      <p>Declared B2B totals: {b2b.status === 'not_provided' ? 'not provided' : b2b.status}</p>
      {Object.entries(b2b.checks).map(([field, check]) => (
        <p key={field}>{field.replaceAll('_', ' ')} · declared {check.declared ?? 'unknown'} · parsed {check.parsed ?? 'unknown'}</p>
      ))}
      {summary.warnings.map(warning => <p role="status" className="text-vermillion" key={warning}>{warning}</p>)}
    </div>
  );
}

export default function PurchaseRegisterUpload({ setCurrentPage, intakeClient, intakeId }) {
  const context = useAppData();
  const clients = context?.clients || [];
  const disabled = context.session.imports_enabled === false;
  const [period, setPeriod] = useState('');
  const [client, setClient] = useState(intakeClient || '');
  const [kind, setKind] = useState('pr');
  const [file, setFile] = useState(null);
  const [job, setJob] = useState(null);
  const [mapping, setMapping] = useState({});
  const [approveMapping, setApproveMapping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lookupId, setLookupId] = useState(intakeId || '');
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    if (!job || !PENDING.has(job.status)) return;
    const controller = new AbortController();
    let timer;
    async function poll() {
      const response = await api.getImport(job.client_gstin, job.import_id, controller.signal);
      if (controller.signal.aborted) return;
      if (response.error) {
        setError(response.error);
        timer = setTimeout(poll, 2000);
      } else {
        setError('');
        setJob(response.data);
      }
    }
    timer = setTimeout(poll, 600);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [job]);

  const resultsScope = job?.status === 'completed' ? JSON.stringify([job.client_gstin, job.import_id, offset]) : '';
  const resultPage = useScopedData(resultsScope, signal => resultsScope
    ? api.getImportResults(job.client_gstin, job.import_id, offset, signal) : Promise.resolve({}));
  const results = resultPage.data;
  const actionRequest = React.useRef(null);
  useEffect(() => () => actionRequest.current?.abort(), []);
  useEffect(() => {
    if (!intakeId || !intakeClient || disabled) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    setBusy(true);
    api.getImport(intakeClient, intakeId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setBusy(false);
      if (result.error) return setError(result.error);
      const loaded = result.data;
      setJob(loaded);
      setPeriod(loaded.filing_period || '');
      if (loaded.status === 'staged' && loaded.kind === 'pr') {
        setMapping(loaded.mappingValid ? loaded.savedMapping : suggestMapping(loaded.columns));
      }
    });
    return () => controller.abort();
  }, [disabled, intakeClient, intakeId]);

  async function perform(action) {
    setError('');
    setBusy(true);
    const controller = new AbortController();
    actionRequest.current?.abort();
    actionRequest.current = controller;
    try {
      await action(controller.signal);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function stage() {
    if (!file) return;
    perform(async signal => {
      const body = new FormData();
      body.append('file', file);
      const response = await api.stageImport(kind, client, body, signal);
      if (signal.aborted) return;
      if (response.error) return setError(response.error);
      const staged = response.data;
      setJob(staged);
      setPeriod(staged.filing_period || '');
      if (staged.kind === 'pr') setMapping(staged.mappingValid ? staged.savedMapping : suggestMapping(staged.columns));
    });
  }

  function commit() {
    if (job.kind === 'pr' && !job.tally_source && REQUIRED.some(([field]) => !mapping[field])) {
      setError('Map the invoice number, vendor GSTIN and taxable value before committing.');
      return;
    }
    perform(async signal => {
      if (job.kind === 'pr' && !job.tally_source && (!context.session.named_firm || approveMapping)) {
        const saved = await api.savePRMapping(job.client_gstin, job.import_id, mapping, signal,
          context.session.named_firm ? job.mappingApproval?.revision ?? 0 : undefined);
        if (signal.aborted) return;
        if (saved.error) return setError(saved.error);
        if (saved.data.revision) {
          setJob(previous => ({ ...previous, mappingApproval: { ...previous.mappingApproval, revision: saved.data.revision } }));
          setApproveMapping(false);
        }
      }
      const response = await api.commitImport(job.client_gstin, job.import_id, mapping, signal, job.kind === 'pr' && period ? period : undefined);
      if (signal.aborted) return;
      if (response.error) return setError(response.error);
      setJob(response.data);
      setOffset(0);
    });
  }

  function lookup() {
    perform(async signal => {
      const response = await api.getImport(client, lookupId.trim(), signal);
      if (signal.aborted) return;
      if (response.error) return setError(response.error);
      const loaded = response.data;
      setJob(loaded);
      setPeriod(loaded.filing_period || '');
      if (loaded.status === 'staged' && loaded.kind === 'pr') {
        setMapping(loaded.mappingValid ? loaded.savedMapping : suggestMapping(loaded.columns));
      }
      setOffset(0);
    });
  }

  function downloadSource() {
    perform(async signal => {
      const response = await api.getImportSource(job.client_gstin, job.import_id, signal);
      if (signal.aborted) return;
      if (response.error || !response.data) return setError(response.error || 'The original file could not be downloaded.');
      const name = 'FinAgent-' + (job.kind === 'pr' ? 'register-' : 'gstr2b-') + job.import_id;
      downloadFile(response.data, name + job.source_document.extension);
    });
  }

  return (
    <div className="ws-page ws-secondary ws-import">
      <WorkspaceHeader title="Import Purchase Register or GSTR-2B" description="Stage source files, review mappings, and check import receipts.">
        <button type="button" className={buttonClass} onClick={() => setCurrentPage('dashboard')}>Back to dashboard</button>
      </WorkspaceHeader>
      {(disabled || context?.source === 'demo') ? (
        <p role="alert">Imports are disabled in this deployment. Use the local app with durable storage.</p>
      ) : <>
        {error && <p role="alert" className="border border-vermillion p-3 text-vermillion">{error}</p>}
        {!job && (
          <div className="ws-panel ws-panel-body ws-upload-inputs">
            <label>Client GSTIN
              <input className={inputClass} list="import-clients" value={client} disabled={busy} onChange={event => { setClient(event.target.value); setJob(null); setOffset(0); }} maxLength={15} />
              <datalist id="import-clients">{clients.map(item => <option key={item.client_gstin} value={item.client_gstin}>{item.client_name}</option>)}</datalist>
            </label>
            <label>Source
              <select className={inputClass} value={kind} disabled={busy} onChange={event => { setKind(event.target.value); setFile(null); setJob(null); setOffset(0); }}>
                <option value="pr">Purchase Register</option><option value="gstr2b">GSTR-2B</option>
              </select>
            </label>
            <label className="ws-file-target"
              onDragOver={event => event.preventDefault()}
              onDrop={event => { event.preventDefault(); setFile(event.dataTransfer.files[0] || null); }}>
              Choose or drop a file, up to {context.session.mode === 'open' ? '1 MiB' : '4 MiB'}
              <input key={kind} className={inputClass} type="file" accept={kind === 'pr'
                ? (context.session.mode === 'open' ? '.csv,.xlsx,.xls' : '.csv,.xlsx,.xls,.xml') : '.json,.xlsx,.xls'}
                onChange={event => setFile(event.target.files[0] || null)} />
            </label>
            {file && <p className="break-all text-sm">Selected file · {file.name}</p>}
            {kind === 'pr' && context.session.mode !== 'open' && <p className="ws-text text-sm">
              TallyPrime XML supports single-month accounting purchase vouchers. Item-wise vouchers and unrecognized ledgers are listed as exclusions.
            </p>}
            <button type="button" className="df-button ws-dark" disabled={busy || !file || !client.trim()} onClick={stage}>Stage file</button>
            <label>Check a previous import ID
              <input className={inputClass} value={lookupId} onChange={event => setLookupId(event.target.value)} />
            </label>
            <button type="button" className={buttonClass} disabled={busy || !lookupId.trim() || !client.trim()} onClick={lookup}>Check status</button>
          </div>
        )}
        {job?.status === 'staged' && job.kind === 'pr' && <label className="block">
          Filing period (optional if all invoice dates are in the same month)
          <input type="month" className={inputClass} value={period} readOnly={Boolean(job.filing_period)} onChange={event => setPeriod(event.target.value)} />
        </label>}
        {job?.filing_period && <p>Filing period: {job.filing_period}</p>}
        {job?.status === 'awaiting_counterpart' && !job.filing_period &&
          <p role="status">Filing period unresolved. Re-stage the file with a verified period to reconcile it.</p>}
        {job && (
          <section className="ws-panel ws-panel-body space-y-4">
            <p role="status" className="font-semibold">{STATUS[job.status]}</p>
            <p className="break-all font-mono text-xs">Import {job.import_id} · {job.client_gstin}</p>
            {job.source_document ? <div className="space-y-2">
              <p className="break-all text-xs">Original SHA-256 · {job.source_document.sha256}</p>
              {job.committed_at && <button type="button" className={buttonClass} disabled={busy} onClick={downloadSource}>
                Download original source
              </button>}
            </div> : job.committed_at ? <p className="ws-text text-sm">Original file was not retained for this import.</p> : null}
            <SectionSummary summary={job.section_summary} />
            {job.tally_source && <div className="space-y-2">
              <p>TallyPrime XML · Company {job.tally_source.company_gstin} · {job.tally_source.accepted} of {job.tally_source.total} vouchers accepted</p>
              {job.tally_source.accepted > 0 && <p>Accepted voucher totals · Taxable ₹{job.tally_source.totals.taxable_value}
                {' · CGST ₹'}{job.tally_source.totals.cgst}{' · SGST/UTGST ₹'}{job.tally_source.totals.sgst}
                {' · IGST ₹'}{job.tally_source.totals.igst}</p>}
              {job.tally_source.skipped > 0 && <p role="status">Partial coverage. {job.tally_source.skipped} vouchers were excluded.</p>}
              {job.status === 'staged' && job.tally_source.issues.length > 0 && <ul className="list-disc pl-5">
                {job.tally_source.issues.slice(0, 20).map(issue => <li key={issue.row}>Voucher {issue.row} · {issue.problem}</li>)}
              </ul>}
              {job.status === 'staged' && job.tally_source.issues.length > 20 && <p>Showing 20 of {job.tally_source.issues.length} exclusions.</p>}
            </div>}
            {job.status === 'staged' ? (
              <>
                {job.kind === 'pr' && !job.tally_source && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {job.mappingApproval ? <p className="sm:col-span-2">Mapping revision {job.mappingApproval.revision} approved by {job.mappingApproval.approved_by}.</p>
                      : job.mappingValid && <p className="sm:col-span-2">Saved mapping matches this schema. Review it before committing.</p>}
                    {!job.mappingValid && job.savedMapping && <p className="sm:col-span-2">File headers changed. Review the mapping before committing.</p>}
                    {FIELDS.map(([key, label]) => (
                      <label key={key}>{label}
                        <select className={inputClass} value={mapping[key] || ''} onChange={event => setMapping(previous => ({ ...previous, [key]: event.target.value }))}>
                          <option value="">Select column</option>
                          {job.columns.map(column => <option key={column}>{column}</option>)}
                        </select>
                      </label>
                    ))}
                  </div>
                )}
                {job.kind === 'pr' && !job.tally_source && context.session.can_approve_mappings && <label className="block">
                  <input type="checkbox" checked={approveMapping} onChange={event => setApproveMapping(event.target.checked)} className="mr-2" />
                  Approve this mapping for future files with these headers
                </label>}
                <button type="button" className="df-button ws-dark" disabled={busy} onClick={commit}>Commit import</button>
              </>
            ) : (
              <>
                {job.summary && <p>Parsed {job.summary.total} · Normalized {job.summary.clean} · Flagged {job.summary.flagged} · Skipped {job.summary.skipped}</p>}
                {job.reconciliation_error && <p role="alert">{job.reconciliation_error}</p>}
                {job.issues?.length > 0 && <ul className="list-disc pl-5">{job.issues.slice(0, 20).map((issue, index) => (
                  <li key={index}>Row {issue.row} · {issue.field} · {issue.problem}</li>
                ))}</ul>}
                {job.issues?.length > 20 && <p>Showing 20 of {job.issues.length} issues.</p>}
                {job.reconciliation && <p>
                  Reconciled {job.reconciliation.total} · Clean {job.reconciliation.clean_matches} · Mismatches {job.reconciliation.mismatches}
                  {' · '}Data quality {job.reconciliation.data_quality} · Adjustments {job.reconciliation.adjustments}
                </p>}
                {resultPage.error && <p role="alert">{resultPage.error}</p>}
                {results && <div className="ws-table-wrap space-y-2">
                  <table className="ws-table">
                    <thead><tr><th>Invoice</th><th>Vendor GSTIN</th><th>Outcome</th><th>ITC at risk</th></tr></thead>
                    <tbody>{results.data.map(row => (
                      <tr key={row.reconciliation_id} className="border-t border-ink/10">
                        <td>{row.invoice_number || 'Unknown'}</td><td>{row.vendor_gstin || 'Unknown'}</td>
                        <td>{row.flag_type || row.mismatch_type || 'Credit or adjustment'}</td>
                        <td>₹{row.itc_at_risk.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                  <button type="button" className={buttonClass} disabled={offset === 0} onClick={() => setOffset(offset - 100)}>Previous</button>
                  <button type="button" className={buttonClass} disabled={offset + 100 >= results.total} onClick={() => setOffset(offset + 100)}>Next</button>
                </div>}
              </>
            )}
            <button type="button" className={buttonClass} disabled={busy} onClick={() => { setJob(null); setFile(null); setError(''); setOffset(0); }}>Start another import</button>
          </section>
        )}
      </>}
    </div>
  );
}
