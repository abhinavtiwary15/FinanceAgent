import { useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';
import { useScopedData } from '../../shared/useScopedData';
import { useAppData } from '../../shared/AppDataContext';
import { pageHash } from '../../shared/routes.mjs';
import { filingMonth, formatCount, formatINR, WorkspaceHeader } from '../../shared/FinancialView';
import { ArrowRight } from 'lucide-react';
import ClosePackPanel from './ClosePackPanel';
import IntakeRequestsPanel from '../imports/IntakeRequestsPanel';

const button = 'df-button df-button-secondary';
const field = 'ws-field block';
const labels = { closed: 'Closed', awaiting_ca_signoff: 'CA sign-off', open: 'Open' };
const initialFilters = { client: '', period: '', mine: false };

function AssignmentForm({ clients, editing, saved, close }) {
  const row = editing?.period;
  const work = editing?.work;
  const [client, setClient] = useState(row?.client_gstin || clients[0] || '');
  const [members, setMembers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const pending = useRef(null);

  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    api.getCloseMembers(client, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setMembers(result.data || []);
      setError(result.error);
    });
    return () => controller.abort();
  }, [client]);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    const result = work
      ? await api.handoffCase(work.id, { ...values, expected_owner: work.owner_user_id }, controller.signal)
      : await api.saveClosePeriod({ ...values, client_gstin: client, filing_period: row?.filing_period || values.filing_period,
        expected_revision: row?.revision || 0 }, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result.error) setError(result.error);
    else saved();
  }

  return (
    <form onSubmit={submit} className="ws-panel ws-panel-body space-y-3">
      <h2 className="section-header">{work ? 'Hand off case' : row ? 'Edit close assignment' : 'Add close period'}</h2>
      {error && <p role="alert" className="text-vermillion">{error}</p>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <label>Client GSTIN<select className={field} value={client} disabled={Boolean(row)} onChange={event => {
          setMembers([]);
          setClient(event.target.value);
        }}>{clients.map(value => <option key={value}>{value}</option>)}</select></label>
        {!work && <label>Filing period<input type="month" name="filing_period" className={field}
          defaultValue={row?.filing_period || ''} disabled={Boolean(row)} required /></label>}
        <label>Owner<select key={client + ':owner:' + members.length} className={field} name="owner_user_id"
          defaultValue={work ? '' : row?.owner_user_id || ''} required>
          <option value="">Choose owner</option>
          {members.filter(member => !work || member.user_id !== work.owner_user_id)
            .map(member => <option key={member.user_id} value={member.user_id}>{member.user_id}</option>)}
        </select></label>
        {!work && <>
          <label>CA reviewer<select key={client + ':reviewer:' + members.length} name="reviewer_user_id" className={field}
            defaultValue={row?.reviewer_user_id || ''} required>
            <option value="">Choose reviewer</option>
            {members.filter(member => member.role === 'ca')
              .map(member => <option key={member.user_id} value={member.user_id}>{member.user_id}</option>)}
          </select></label>
          <label>Due date<input type="date" name="due_date" className={field} defaultValue={row?.due_date || ''} required /></label>
        </>}
      </div>
      <label>{work ? 'Handoff note' : 'Assignment note'}<textarea required={Boolean(work)} className={field} rows={2} name="note" maxLength={1000} /></label>
      <div className="flex gap-2"><button className="df-button ws-dark" type="submit" disabled={busy || !members.length}>Save assignment</button>
        <button className={button} type="button" onClick={close}>Cancel</button></div>
    </form>
  );
}

function PeriodCard({ period, canManage, edit, handoff }) {
  const { inputs } = period;
  const [showPack, setShowPack] = useState(false);
  const [showIntake, setShowIntake] = useState(false);
  const [signed, setSigned] = useState(null);
  const [vendorFilter, setVendorFilter] = useState('');
  const [caseOffset, setCaseOffset] = useState(0);
  const [caseReload, setCaseReload] = useState(0);
  const [caseSearch, setCaseSearch] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const useBoardPreview = caseOffset === 0 && !caseSearch;
  const casePage = useScopedData(JSON.stringify([period.id, caseOffset, caseSearch, caseReload]), signal => useBoardPreview
    ? Promise.resolve({ data: null })
    : api.getPeriodCases(period.id, { offset: caseOffset, search: caseSearch }, signal));
  const cases = useBoardPreview ? period.cases : casePage.data?.cases ?? [];
  const caseCount = useBoardPreview ? period.case_count : casePage.data?.case_count;
  const nextCases = useBoardPreview ? (period.cases_truncated ? cases.length : null) : casePage.data?.next_offset ?? null;

  function showCasePage(offset) {
    setCaseOffset(offset);
    setVendorFilter('');
  }

  function applyCaseSearch(search) {
    setCaseSearch(search);
    setSearchDraft(search);
    showCasePage(0);
    setCaseReload(value => value + 1);
  }
  const vendors = Map.groupBy(cases.filter(work => work.status !== 'closed' && work.vendor_gstin),
    work => work.vendor_gstin);
  const selectedVendor = vendors.has(vendorFilter) ? vendorFilter : '';
  const visibleCases = selectedVendor ? vendors.get(selectedVendor) : cases;
  const covered = inputs.coverage === 'reconciled';
  const latestPack = signed || period.latest_pack;
  return (
    <article className="ws-panel ws-board-period" data-coverage={covered ? "reconciled" : "blocked"} aria-labelledby={"period-" + period.id}>
      <header className="ws-panel-heading ws-period-head">
        <div>
          <span className="ws-status" data-tone={covered ? "success" : "warning"}>{covered ? "Inputs reconciled" : inputs.blocker || "Coverage pending"}</span>
          <h2 id={"period-" + period.id} className="ws-period-name" tabIndex={-1}>{period.client_gstin}</h2>
          <p className="ws-text">{filingMonth(period.filing_period) || "Filing period unavailable"}</p>
        </div>
        <div className="ws-actions">
          {canManage && <button type="button" className={button} onClick={edit}>Edit assignment</button>}
          <button type="button" className={button} onClick={() => setShowIntake(value => !value)} aria-expanded={showIntake}>
            {showIntake ? "Hide document requests" : "Document requests"}
          </button>
          <button type="button" className="df-button ws-dark" onClick={() => setShowPack(value => !value)} aria-expanded={showPack}>
            {showPack ? "Hide close pack" : "Review close pack"}
          </button>
        </div>
      </header>
      <dl className="ws-period-facts">
        <div><dt className="ws-label">Owner</dt><dd>{period.owner_user_id || "Unassigned"}</dd></div>
        <div><dt className="ws-label">CA reviewer</dt><dd>{period.reviewer_user_id || "Unassigned"}</dd></div>
        <div><dt className="ws-label">Internal due date</dt><dd className="ws-mono">{period.due_date || "Unset"}</dd></div>
        <div><dt className="ws-label">Period ITC at risk</dt><dd className="ws-mono">{inputs.summary && Number.isSafeInteger(inputs.summary.itc_at_risk_cents)
          ? formatINR(inputs.summary.itc_at_risk_cents / 100) : "unavailable"}</dd></div>
      </dl>
      <div className="ws-board-evidence ws-text">
        {inputs.summary && <p><strong>Reconciliation</strong> · {formatCount(inputs.summary.clean_matches)} clean matches · {formatCount(inputs.summary.mismatches)} discrepancies · {formatCount(inputs.summary.data_quality)} data-quality flags</p>}
        <p><strong>Last case evidence</strong> · {period.last_evidence_at ? new Date(period.last_evidence_at).toLocaleString() : "Unavailable"}</p>
        {latestPack && <p><span className="ws-status" data-tone={(latestPack.unsupported_rows || latestPack.quarantined_adjustments) ? 'warning' : 'success'}>
          {(latestPack.unsupported_rows || latestPack.quarantined_adjustments) ? 'Signed qualified pack' : 'Signed pack'} · Version {latestPack.version}
        </span>
          {latestPack.source_coverage === 'changed' && ' · New source files need review'}
          {latestPack.source_coverage === 'unavailable' && ' · Latest source coverage unavailable'}
        </p>}
      </div>
      {period.source_files?.length > 0 && <details className="ws-board-details">
        <summary>Source files · {period.source_files.length}</summary>
        <ul className="ws-text">{period.source_files.map(file => <li key={file.id}>
          {file.kind === "pr" ? "Register" : "GSTR-2B"} · {file.status.replaceAll("_", " ")} · <span className="ws-mono">{file.id}</span>
        </li>)}</ul>
      </details>}
      {(showPack || showIntake) && <div className="ws-panel-body space-y-3">
        {showPack && <ClosePackPanel period={period} onSigned={setSigned} canManage={canManage} onAssign={edit} />}
        {showIntake && <IntakeRequestsPanel period={period} />}
      </div>}
      {period.carried?.length > 0 && <details className="ws-board-details">
        <summary>Carried from an earlier period · {period.carried.length}</summary>
        <ul className="ws-text">{period.carried.map(item => <li key={item.reconciliation_id}>
          {item.case_id ? <a className="ws-link" href={pageHash("invoice", item.reconciliation_id)}>
            {item.invoice_number || "Invoice case"}</a> : item.invoice_number || "Unknown invoice"}
          {" · "}{item.from_period} · {item.owner_user_id || "unassigned"} · {item.reason}
        </li>)}</ul>
      </details>}
      <div className="ws-board-controls">
        <div><h3 className="ws-label">Review cases</h3>
          {Number.isSafeInteger(caseCount) && <p className="ws-text">{formatCount(caseCount)} {caseSearch ? 'matching cases' : 'in this period'}
            {cases.length > 0 && caseCount > cases.length &&
              ` · Showing ${formatCount(caseOffset + 1)}–${formatCount(caseOffset + cases.length)}`}</p>}</div>
        {vendors.size > 0 && <label className="ws-field-group">
          <span className="ws-label">Group open work by supplier</span>
          <select className={field} value={selectedVendor} onChange={event => setVendorFilter(event.target.value)}>
            <option value="">All cases shown for this period</option>
            {[...vendors].map(([vendor, group]) => <option key={vendor} value={vendor}>
              {vendor} · {group.length} open {group.length === 1 ? "case" : "cases"} shown
            </option>)}
          </select>
        </label>}
      </div>
      {period.case_count > 0 && <form className="ws-actions" onSubmit={event => {
        event.preventDefault();
        applyCaseSearch(searchDraft.trim());
      }}>
        <label className="ws-field-group"><span className="ws-label">Invoice number or supplier GSTIN</span>
          <input type="search" className={field} maxLength={120} value={searchDraft}
            onChange={event => setSearchDraft(event.target.value)} />
        </label>
        <button type="submit" className={button}>Search period cases</button>
        {caseSearch && <button type="button" className={button} onClick={() => applyCaseSearch('')}>Clear case search</button>}
      </form>}
      {!useBoardPreview && casePage.loading ? <p role="status" className="ws-state">Loading cases…</p>
        : !useBoardPreview && casePage.error ? <div role="alert" className="ws-state">
          <p>{casePage.error}</p>
          <button type="button" className={button} onClick={() => setCaseReload(value => value + 1)}>Retry case page</button>
        </div>
        : visibleCases.length ? <ul className="ws-inline-list ws-case-list">{visibleCases.map(work => (
        <li key={work.id}>
          <div>
            <a href={pageHash("invoice", work.reconciliation_id)} className="ws-link ws-mono">
              {work.invoice_number || "Invoice case"} <ArrowRight size={14} aria-hidden="true" />
            </a>
            <p className="ws-text">{work.blocker || labels[work.status]} · {work.owner_user_id || "Unassigned"}</p>
            <p className="ws-text">{work.vendor_gstin || "Supplier unavailable"}{work.created_at && <> · Opened{" "}
              <time dateTime={work.created_at}>{new Date(work.created_at).toLocaleDateString()}</time></>}</p>
          </div>
          <div>
            <span className="ws-status" data-tone={work.status === "closed" ? "success" : work.status === "awaiting_ca_signoff" ? "warning" : "info"}>{labels[work.status] || work.status}</span>
            <p className="ws-case-exposure">{work.flag_type ? "Excluded from exposure" : work.itc_at_risk == null ? "Exposure unavailable" : formatINR(work.itc_at_risk)}</p>
          </div>
          {canManage && work.status !== "closed" && <div className="ws-actions"><button type="button" className={button} onClick={() => handoff(work)}>Hand off case</button></div>}
        </li>
      ))}</ul> : <p className="ws-state">{caseSearch ? 'No matching cases.' : caseOffset > 0
        ? 'No cases on this page.' : 'No cases opened for this period.'}</p>}
      {(caseOffset > 0 || nextCases !== null) && <nav className="ws-actions" aria-label={`Cases for ${period.client_gstin}, ${filingMonth(period.filing_period)}`}>
        <button type="button" className={button} disabled={caseOffset === 0}
          onClick={() => showCasePage(Math.max(0, caseOffset - 20))}>Previous cases</button>
        <button type="button" className={button} disabled={nextCases === null}
          onClick={() => showCasePage(nextCases)}>Next cases</button>
      </nav>}
      {period.handoffs.length > 0 && <details className="ws-board-details">
        <summary>Recent assignments</summary>
        <ul className="ws-text">{period.handoffs.map((entry, index) => <li key={`${entry.changed_at}-${entry.actor_user_id}-${entry.next_owner}-${index}`}>
          {entry.actor_user_id} assigned {entry.next_owner} on {new Date(entry.changed_at).toLocaleString()}{entry.note && " · " + entry.note}
        </li>)}</ul>
      </details>}
    </article>
  );
}

function ClosePriorities({ periods }) {
  return <section className="ws-panel" aria-labelledby="close-priorities">
    <header className="ws-panel-heading"><div><h2 id="close-priorities">Close priorities</h2><p className="ws-text">Source coverage and the next recorded blocker for each period.</p></div></header>
    <div className="ws-table-wrap" role="region" aria-label="Close priorities" tabIndex={0}>
      <table className="ws-table ws-close-priorities">
        <thead><tr><th scope="col">Client GSTIN</th><th scope="col">Filing period</th><th scope="col">Internal due date</th><th scope="col">Coverage</th><th scope="col">Outstanding work</th><th scope="col" className="ws-number">Action</th></tr></thead>
        <tbody>{periods.map(period => {
          const covered = period.inputs.coverage === "reconciled";
          const active = period.cases.find(work => work.status !== "closed");
          const priority = period.inputs.blocker || (period.latest_pack?.source_coverage === 'changed' && 'Review new source files') ||
            active?.blocker || (active && labels[active.status]) ||
            (period.latest_pack ? "Signed pack · Version " + period.latest_pack.version : "Review period");
          return <tr key={period.id}>
            <th scope="row" className="ws-table-id">{period.client_gstin}</th>
            <td className="ws-mono">{filingMonth(period.filing_period)}</td>
            <td className="ws-mono">{period.due_date || 'Unset'}</td>
            <td><span className="ws-status" data-tone={covered ? "success" : "warning"}>{covered ? "Reconciled" : period.inputs.coverage === 'partial' ? 'Partial' : 'Pending'}</span></td>
            <td>{priority}</td>
            <td className="text-right"><button type="button" className="ws-table-action inline-flex items-center gap-1"
              aria-label={"Review period for " + period.client_gstin + ", " + filingMonth(period.filing_period)} onClick={() => document.getElementById("period-" + period.id)?.focus()}>
              Review period <ArrowRight size={14} aria-hidden="true" />
            </button></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}

export default function FirmCloseBoard({ packsOnly = false }) {
  const appData = useAppData();
  const isDemo = appData?.source === 'demo';
  const hostedReadOnly = Boolean(appData) && !isDemo && appData.session?.imports_enabled === false;
  const waitingForSource = Boolean(appData) && !appData.prefetchDone;
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState(null);
  const [editing, setEditing] = useState(null);
  const [filters, setFilters] = useState(initialFilters);

  useEffect(() => {
    if (waitingForSource || isDemo || hostedReadOnly) return;
    const controller = new AbortController();
    api.getClosePeriods(offset, filters, controller.signal).then(result => {
      if (!controller.signal.aborted) setState(previous => ({ ...result, offset, revision, filters,
        clients: result.data?.clients ?? previous?.clients }));
    });
    return () => controller.abort();
  }, [offset, revision, filters, waitingForSource, isDemo, hostedReadOnly]);

  function updateFilters(next) {
    setEditing(null);
    setOffset(0);
    setFilters(next);
  }

  const current = !waitingForSource && state?.offset === offset && state.revision === revision && state.filters === filters ? state : null;
  const data = current?.data;
  const filtered = filters.client || filters.period || filters.mine;
  return (
    <div className="ws-page ws-close-board">
      <WorkspaceHeader title={packsOnly ? "Close Packs" : "Firm Close Board"} description={packsOnly
        ? "Select a client and filing period to review its evidence and signed working papers."
        : "Review filing-period coverage, assign outstanding work and open signed working papers."}>
        {packsOnly ? <a href={pageHash("close")} className={button}>Firm Close Board</a> : !hostedReadOnly && <>
          <a href={pageHash("quarantine")} className={button}>Review import exceptions</a>
          {!isDemo && data?.can_manage && <button type="button" className="df-button ws-dark" onClick={() => setEditing({})}>Add close period</button>}
        </>}
      </WorkspaceHeader>
      {data?.data.length > 0 && <dl className="ws-mini-strip" aria-label="Coverage on this page">
        <div><dt>Periods on this page</dt><dd>{formatCount(data.data.length)}</dd></div>
        <div><dt>Inputs reconciled</dt><dd>{formatCount(data.data.filter(period => period.inputs.coverage === "reconciled").length)}</dd></div>
        <div><dt>Coverage pending</dt><dd>{formatCount(data.data.filter(period => period.inputs.coverage !== "reconciled").length)}</dd></div>
      </dl>}
      {isDemo ? (
        <p role="status" className="ws-panel ws-state">Firm close board is not available in demo mode.</p>
      ) : hostedReadOnly ? (
        <p role="status" className="ws-panel ws-state">Firm close board and close packs require a writable server with durable SQLite storage. This hosted deployment shows read-only BigQuery reconciliation views.</p>
      ) : <>
        {state?.clients && <div role="group" aria-label="Close period filters" className="ws-panel flex flex-wrap items-end gap-4">
          <label>Client GSTIN<select className={field} value={filters.client}
            onChange={event => updateFilters({ ...filters, client: event.target.value })}>
            <option value="">All assigned clients</option>
            {state.clients.map(client => <option key={client} value={client}>{client}</option>)}
          </select></label>
          <label>Filing month<input type="month" className={field} value={filters.period}
            onChange={event => updateFilters({ ...filters, period: event.target.value })} /></label>
          <label className="self-center"><input type="checkbox" checked={filters.mine}
            onChange={event => updateFilters({ ...filters, mine: event.target.checked })} /> My assignments</label>
          {filtered && <button type="button" className={button} onClick={() => updateFilters(initialFilters)}>Clear filters</button>}
        </div>}
        {!current && <p role="status" className="ws-panel ws-state">Loading close periods…</p>}
        {current?.error && <p role="alert" className="ws-panel ws-state">{current.error}</p>}
        {data && !data.data.length && <p role="status" className="ws-panel ws-state">
          {filtered ? 'No close periods match these filters.' : 'No close periods on this page.'}
        </p>}
        {editing && data && <AssignmentForm clients={data.clients} editing={editing}
          key={editing.work?.id || editing.period?.id || 'new'} close={() => setEditing(null)}
          saved={() => { setEditing(null); setRevision(value => value + 1); }} />}
        {!packsOnly && data?.data.length > 0 && <ClosePriorities periods={data.data} />}
        {data?.data.map(period => <PeriodCard period={period} key={period.id} canManage={data.can_manage}
          edit={() => setEditing({ period })} handoff={work => setEditing({ period, work })} />)}
        {data && (offset > 0 || data.next_offset !== null) && <nav aria-label="Close board pages" className="flex gap-2">
          <button type="button" className={button} disabled={offset === 0} onClick={() => setOffset(offset - 25)}>Previous</button>
          <button type="button" className={button} disabled={data.next_offset === null} onClick={() => setOffset(data.next_offset)}>Next</button>
        </nav>}
      </>}
    </div>
  );
}
