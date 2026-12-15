import React, { useState, useEffect } from 'react';
import { api, safeStr } from '../../shared/api';
import { useScopedData } from '../../shared/useScopedData';
import { useAppData } from '../../shared/AppDataContext';
import { SkeletonCard } from '../../shared/Skeleton';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { formatINR, reconciliationLabel, RiskLabel, WorkspaceHeader } from '../../shared/FinancialView';

export default function MismatchDetection({ setCurrentPage, setSelectedInvoice, setDefaultDraftType }) {
  const contextData = useAppData();

  const [position, setPosition] = useState({ client: '', index: 0 });
  const [filter, setFilter] = useState('');
  const clients = contextData?.clients || [];
  const preferredSource = contextData?.bigqueryAvailable === false ? 'local' : undefined;
  const selectedClient = clients.some(client => client.client_gstin === filter) ? filter : '';
  const result = useScopedData(JSON.stringify([selectedClient, preferredSource]), signal => api.getReconciliation({
    client_gstin: selectedClient, limit: 100, exclude_clean: true, source: preferredSource,
  }, signal));
  const queue = result.data?.data || [];
  const currentIndex = position.client === selectedClient && queue.length ? Math.min(position.index, queue.length - 1) : 0;
  const setCurrentIndex = update => setPosition({ client: selectedClient, index: update(currentIndex) });
  const current = queue[currentIndex];
  const mismatch = safeStr(current?.mismatch_type);
  const register = current?.pr_total_itc_claimed;
  const statement = current?.b_itc_available;
  const registerFiled = mismatch !== "MISSING_IN_REGISTER" && formatINR(register) !== "—";
  const statementFiled = mismatch !== "MISSING_IN_2B" && formatINR(statement) !== "—";
  const difference = registerFiled && statementFiled ? Math.abs(Number(register) - Number(statement)) : null;
  const sourceLabel = contextData.source === "demo" ? "Synthetic fixtures" : preferredSource === "local" ? "Imported locally" : "BigQuery (cloud)";

  function openInvoice() {
    setSelectedInvoice({ reconciliation_id: current.reconciliation_id });
    setCurrentPage("invoice");
  }

  return <div className="ws-page ws-mismatch">
    <WorkspaceHeader title="Mismatch Detection & Review" description="Compare source values, inspect discrepancy evidence and record the review decision.">
      <button type="button" onClick={() => setCurrentPage("ledger")} className="df-button df-button-secondary">GST Reconciliation Ledger</button>
    </WorkspaceHeader>
    <div className="ws-toolbar">
      <label><span className="ws-label">Client</span>
        <select className="ws-field" value={selectedClient}
          onChange={event => { setFilter(event.target.value); setPosition({ client: event.target.value, index: 0 }); }}>
          <option value="">All Clients</option>
          {clients.map(client => <option key={client.client_gstin} value={client.client_gstin}>{client.client_gstin}</option>)}
        </select>
      </label>
      <div className="ws-context"><span className="ws-label">Data source</span><span className="ws-source-value">{sourceLabel}</span></div>
      {current && <nav className="ws-actions ws-review-navigation" aria-label="Mismatch queue">
        <span className="ws-text ws-mono" role="status">Case {currentIndex + 1} of {queue.length}{result.data.total > queue.length && <small className="block ws-text">{queue.length} of {result.data.total} records loaded</small>}</span>
        <button type="button" className="df-button df-button-secondary" disabled={currentIndex === 0} onClick={() => setCurrentIndex(index => index - 1)}><ArrowLeft size={14} aria-hidden="true" /> Prev Case</button>
        <button type="button" className="df-button df-button-secondary" disabled={currentIndex === queue.length - 1} onClick={() => setCurrentIndex(index => index + 1)}>Next Case <ArrowRight size={14} aria-hidden="true" /></button>
      </nav>}
    </div>
    {result.loading ? <SkeletonCard height={260} /> : result.error ? <section className="ws-panel ws-state" role="alert">
      <h2>Queue Unavailable</h2><p>{result.error}</p>
      <button type="button" onClick={() => window.location.reload()} className="df-button df-button-secondary mt-3">Retry</button>
    </section> : !current ? <section className="ws-panel ws-state"><h2>Queue Clear</h2><p>No mismatch cases in this scope.</p></section> : <>
      <section className="ws-case-hero" aria-label="Current discrepancy">
        <div>
          <div className="ws-actions"><RiskLabel risk={current.risk_label} /><span className="ws-text">{reconciliationLabel(mismatch) || "Discrepancy"}</span></div>
          <h2>{safeStr(current.invoice_number) || "Invoice case"}</h2>
          <p className="ws-text">{safeStr(current.vendor_name) || "Supplier unavailable"}</p>
        </div>
        <div><p className="ws-label">ITC at risk</p><p className="ws-number">{formatINR(current.itc_at_risk)}</p></div>
      </section>
      <div className="ws-case-grid">
        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Ledger comparison</h2><p className="ws-text">Source amounts for this invoice</p></div></header>
          <div className="ws-panel-body">
            <dl className="ws-facts">
              <div><dt>Purchase register · claimed tax</dt><dd className="ws-mono">{mismatch === "MISSING_IN_REGISTER" ? "No register record" : formatINR(register)}</dd></div>
              <div><dt>GSTR-2B · filed tax</dt><dd className="ws-mono">{mismatch === "MISSING_IN_2B" ? "Not filed" : formatINR(statement)}</dd></div>
              {difference > 0 && <div><dt>Tax difference</dt><dd className="ws-mono ws-critical-text">{formatINR(difference)}</dd></div>}
            </dl>
          </div>
          <div className="ws-panel-footer ws-actions">
            <button type="button" onClick={openInvoice} className="df-button ws-dark">Compare Ledgers Side-by-Side <ArrowRight size={14} aria-hidden="true" /></button>
            <button type="button" onClick={() => { setDefaultDraftType("client"); openInvoice(); }} className="df-button df-button-secondary">Draft client explanation</button>
          </div>
        </section>
        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Invoice details</h2><p className="ws-text">Client, supplier and filing context</p></div></header>
          <dl className="ws-panel-body ws-facts">
            <div><dt>Vendor GSTIN</dt><dd className="ws-mono">{safeStr(current.vendor_gstin) || "—"}</dd></div>
            <div><dt>Client GSTIN</dt><dd className="ws-mono">{safeStr(current.client_gstin) || "—"}</dd></div>
            <div><dt>Invoice date</dt><dd className="ws-mono">{safeStr(current.pr_invoice_date) || safeStr(current.invoice_date) || "—"}</dd></div>
            <div><dt>Filing period</dt><dd className="ws-mono">{safeStr(current.filing_period) || "Unavailable"}</dd></div>
          </dl>
        </section>
      </div>
      <section className="ws-panel ws-case-evidence">
        <header className="ws-panel-heading"><div><h2>Discrepancy evidence</h2></div>
          <span className="ws-text">{current.explanation_source === "gemini" ? "Gemini" : current.explanation_source === "template" ? "Rule-based template" : "Source unavailable"}</span>
        </header>
        <div className="ws-panel-body ws-evidence-copy">
          <p>{safeStr(current.explanation) || "No explanation available for this invoice."}</p>
          {current.recommended_action && <p className="ws-text"><strong>Recommended action</strong> · {current.recommended_action}</p>}
        </div>
      </section>
      <section className="ws-panel">
        <header className="ws-panel-heading"><div><h2>Review decision</h2><p className="ws-text">Record the outcome and any reviewer notes.</p></div></header>
        <div className="ws-panel-body"><ReviewEditor key={current.reconciliation_id} id={current.reconciliation_id} /></div>
      </section>
    </>}
  </div>;
}

function ReviewEditor({ id }) {
  const appData = useAppData();
  const isDemo = appData?.source === 'demo';
  const waitingForSource = Boolean(appData) && !appData.prefetchDone;
  const reviewScope = waitingForSource ? 'pending' : isDemo ? 'demo' : id;
  const result = useScopedData(reviewScope, signal =>
    waitingForSource || isDemo ? Promise.resolve({ data: null }) : api.getReview(id, signal));
  if (waitingForSource || (!isDemo && result.loading)) return <p role="status">Loading saved review…</p>;
  if (isDemo) {
    return <p role="status" className="ws-text">Review status saving is not available in demo mode.</p>;
  }
  if (result.error) return <p role="alert" className="text-vermillion">{result.error}</p>;
  return <ReviewForm id={id} initial={result.data} />;
}

function ReviewForm({ id, initial }) {
  const [status, setStatus] = useState(initial.status);
  const [note, setNote] = useState(initial.note);
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const request = React.useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  async function save(event) {
    event.preventDefault();
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFeedback(null);
    const result = await api.saveReview(id, status, note, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    setFeedback(result.error ? { error: result.error } : { saved: true });
  }

  return <form onSubmit={save} className="ws-review-form space-y-3">
    <label className="block"><span className="ws-label">Review status</span>
      <select value={status} onChange={event => { setStatus(event.target.value); setFeedback(null); }} disabled={busy}>
        <option value="open">Open</option><option value="accepted">Accepted</option><option value="escalated">Escalated</option>
      </select>
    </label>
    <label className="block"><span className="ws-label">Review note</span>
      <textarea className="block w-full border border-ink/30 p-2" maxLength={2000} value={note}
        onChange={event => { setNote(event.target.value); setFeedback(null); }} disabled={busy} />
    </label>
    <button className="df-button ws-dark" disabled={busy}>
      {busy ? 'Saving…' : 'Save review'}
    </button>
    {feedback?.error && <p role="alert" className="text-vermillion">{feedback.error}</p>}
    {feedback?.saved && <p role="status">Review saved.</p>}
  </form>;
}
