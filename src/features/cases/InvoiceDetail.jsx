import { useState, useEffect, useRef } from 'react';
import { api, safeStr, safeFloat } from '../../shared/api';
import { useAppData } from '../../shared/AppDataContext';
import InvoiceCase from './InvoiceCase';
import PushToTalk from '../../shared/PushToTalk';
import { ArrowDown, ArrowLeft, Copy, Printer } from 'lucide-react';
import { filingMonth, formatINR, reconciliationLabel, RiskLabel, WorkspaceHeader } from '../../shared/FinancialView';

export default function InvoiceDetail({ reconciliationId, setCurrentPage, defaultDraftType, onDraftTypeConsumed, sandbox }) {
  const { source, session } = useAppData();
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [responseStatus, setResponseStatus] = useState(null);
  const [error, setError] = useState(null);

  // Communication draft states
  const [draftType, setDraftType] = useState(null); // 'vendor' or 'client'
  const [lang, setLang] = useState('en');          // 'en' or 'hi'
  const [draftText, setDraftText] = useState('');
  const [draftProvenance, setDraftProvenance] = useState(null);
  const draftRequest = useRef(null);
  const [speechStatus, setSpeechStatus] = useState(null);
  const [speechRetry, setSpeechRetry] = useState(0);
  const speechEligible = Boolean(
    session?.user_id && session.user_id !== 'public-demo' && session.mode !== 'open' &&
    !session.demo_mode && typeof navigator !== 'undefined' && !/\bElectron\b/i.test(navigator.userAgent),
  );
  const speechScope = speechEligible ? JSON.stringify([session.user_id, session.tenant, speechRetry]) : null;
  const currentSpeechStatus = speechStatus?.scope === speechScope ? speechStatus : null;

  useEffect(() => {
    if (!speechScope) return undefined;
    const controller = new AbortController();
    const unavailable = 'Could not check whether local dictation is available.';
    async function refresh() {
      try {
        const { data, error: statusError } = await api.getSpeechStatus(controller.signal);
        if (controller.signal.aborted) return;
        const ready = Boolean(data?.enabled && data?.ready);
        setSpeechStatus({ scope: speechScope, ready,
          reason: statusError || !data ? unavailable : data.reason || 'Local dictation is unavailable on this host.' });
      } catch {
        if (!controller.signal.aborted) setSpeechStatus({ scope: speechScope, ready: false, reason: unavailable });
      }
    }
    void refresh();
    return () => controller.abort();
  }, [speechScope]);
  const copyTimer = useRef(null);
  const draftScrollTimer = useRef(null);
  const [copyError, setCopyError] = useState('');
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState(null);
  const [copied, setCopied] = useState(false);

  // Ref to Communication Drafting Center — used to scroll into view from action buttons
  const cdcRef = useRef(null);

  const fetchDraft = async (type, language) => {
    if (!type) return;
    draftRequest.current?.abort();
    const request = new AbortController();
    draftRequest.current = request;
    clearTimeout(copyTimer.current);
    setCopied(false);
    setCopyError('');
    setDraftProvenance(null);
    setDraftText('');
    setDraftLoading(true);
    setDraftError(null);

    try {
      const { data, error: err } = await api.getCommunicationDraft(reconciliationId, type, language, request.signal);
      if (request.signal.aborted) return;
      if (err) {
        setDraftError(safeStr(err));
      } else if (data && data.draft) {
        setDraftText(typeof data.draft === 'string' ? data.draft : safeStr(data.draft));
        setDraftProvenance(data.provenance || { source: data.source });
      } else {
        setDraftError('Failed to retrieve draft content from server.');
      }
    } catch (err) {
      if (!request.signal.aborted) setDraftError(safeStr(err?.message || 'Network error occurred while fetching draft.'));
    } finally {
      if (!request.signal.aborted) setDraftLoading(false);
    }
  };

  const handleSelectDraftType = (type) => {
    setDraftType(type);
    fetchDraft(type, lang);
  };

  const handleToggleLang = (newLang) => {
    setLang(newLang);
    if (draftType) {
      fetchDraft(draftType, newLang);
    }
  };

  const handleCopyToClipboard = async () => {
    setCopyError('');
    setCopied(false);
    const current = draftRequest.current;
    try {
      await navigator.clipboard.writeText(draftText);
      if (current?.signal.aborted) return;
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      if (!current?.signal.aborted) setCopyError('Could not copy the draft. Select and copy the text manually.');
    }
  };

  /**
   * Triggered by the action-panel draft buttons.
   * Selects the draft type and
   * smoothly scrolls the Communication Drafting Center into view so the
   * user can see the generated draft without manually scrolling.
   */
  const handleQuickDraft = (type) => {
    handleSelectDraftType(type);
    // Slight delay so the CDC has rendered its loading state before we scroll
    scrollToDraft(80);
  };

  function scrollToDraft(delay) {
    clearTimeout(draftScrollTimer.current);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    draftScrollTimer.current = setTimeout(() => cdcRef.current?.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' }), delay);
  }

  // When navigated from MismatchDetection with a pre-selected draft type
  // (e.g. Escalate Discrepancy → client draft), auto-trigger after data loads.
  useEffect(() => {
    if (defaultDraftType && !loading && detail) {
      handleSelectDraftType(defaultDraftType);
      onDraftTypeConsumed?.();
      scrollToDraft(150);
    }
  }, [defaultDraftType, loading, detail]);

  useEffect(() => {
    const controller = new AbortController();
    setDraftText('');
    setDraftProvenance(null);
    setDraftType(null);
    setDraftLoading(false);
    setDraftError(null);
    setDetail(null);
    async function fetchDetail() {
      if (!reconciliationId) {
        setDetail(null);
        setError('No invoice selected — return to the Ledger');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);

      const { data, error: err, status } = await api.getReconciliationDetail(reconciliationId, controller.signal);
      if (controller.signal.aborted) return;
      setResponseStatus(status);
      if (err) {
        setError(err);
      } else {
        setDetail(data);
      }
      setLoading(false);
    }
    fetchDetail();
    return () => { controller.abort(); draftRequest.current?.abort(); clearTimeout(copyTimer.current); clearTimeout(draftScrollTimer.current); };
  }, [reconciliationId]);

  if (loading) return <div className="ws-page"><WorkspaceHeader title="Invoice Audit Analysis" />
    <p role="status" className="ws-panel ws-state">Retrieving comparative ledgers…</p></div>;

  if (error || !detail) return <div className="ws-page">
    <WorkspaceHeader title={responseStatus === 404 ? "Invoice Record Not Found" : "Invoice Record Unavailable"}>
      <button type="button" className="df-button df-button-secondary" onClick={() => setCurrentPage("ledger")}>Return to Ledger</button>
    </WorkspaceHeader>
    <p role="alert" className="ws-panel ws-state">Unable to locate the reconciliation record. {error}</p>
  </div>;

  if (detail.flag_type === "UNKNOWN_AMOUNT" || (detail.case_evidence_archived && detail.mismatch_type === "DUPLICATE_CLAIM")) {
    const missing = detail.flag_type === "UNKNOWN_AMOUNT";
    return <div className="ws-page ws-invoice">
      <WorkspaceHeader title={missing ? "Missing invoice amounts" : "Internal duplicate review"}>
        <button type="button" className="df-button df-button-secondary" onClick={() => setCurrentPage("ledger")}>Return to Ledger</button>
      </WorkspaceHeader>
      <section className="case-invoice-hero">
        <div><p className="ws-label">{detail.client_gstin}</p><h2>{detail.invoice_number}</h2>
          <p>{missing ? "A taxable value or ITC amount is missing or invalid. This record is excluded from ITC exposure." : "The original duplicate claim is kept in the case evidence. Review the latest source check below."}</p>
          {missing && detail.case_evidence_archived && <p>This is the original case evidence. Review the latest evidence below.</p>}
        </div>
      </section>
      <InvoiceCase key={reconciliationId} reconciliationId={reconciliationId} />
    </div>;
  }

  const mismatch = safeStr(detail.mismatch_type);
  const missingRegister = mismatch === "MISSING_IN_REGISTER";
  const missingStatement = mismatch === "MISSING_IN_2B";
  const followUp = ["MISSING_IN_2B", "AMOUNT_MISMATCH", "TIMING_DIFFERENCE"].includes(mismatch);
  const scoredAt = typeof detail.scored_at === "string" && Number.isFinite(Date.parse(detail.scored_at)) ? detail.scored_at : null;
  const variance = detail.itc_variance == null ? null : safeFloat(detail.itc_variance);
  const draftLabel = followUp ? "Draft Vendor Follow-Up" : "Draft Internal Review";
  const sourceLabel = value => value === "gemini" ? "Gemini" : value === "template" ? "Rule-based template" : "Source unavailable";
  const rows = [
    ["Taxable value", detail.pr_taxable_value, detail.b_taxable_value],
    ["CGST", detail.pr_cgst, detail.b_cgst],
    ["SGST", detail.pr_sgst, detail.b_sgst],
    ["IGST", detail.pr_igst, detail.b_igst],
    ["Total ITC", detail.pr_total_itc_claimed, detail.b_itc_available],
  ];
  return <div className="ws-page ws-invoice">
    <WorkspaceHeader title="Invoice Audit Analysis" description="Invoice evidence, reconciliation and CA review.">
      <button type="button" onClick={() => setCurrentPage("ledger")} className="df-button df-button-secondary"><ArrowLeft size={15} aria-hidden="true" /> Back to ledger</button>
      <button type="button" disabled={source !== "live"} onClick={() => { if (source === "live") window.print(); }}
        className="df-button df-button-secondary"><Printer size={15} aria-hidden="true" /> Print record</button>
    </WorkspaceHeader>
    <section className="case-invoice-hero" aria-label="Invoice identity and exposure">
      <div>
        <div className="ws-actions"><RiskLabel risk={detail.risk_label} /><span>{reconciliationLabel(mismatch) || "Reconciliation record"}</span></div>
        <h2>{safeStr(detail.invoice_number) || "Invoice"}</h2>
        <p>{safeStr(detail.vendor_name) || "Supplier unavailable"} {detail.vendor_gstin && <> · <span className="ws-mono">{detail.vendor_gstin}</span></>}</p>
      </div>
      <div className="case-exposure"><p className="ws-label">ITC at risk</p><p className="ws-mono">{formatINR(detail.itc_at_risk)}</p>
        {variance !== null && <small>ITC variance (PR minus 2B) · {formatINR(variance)}</small>}</div>
      <dl className="case-identity-facts">
        <div><dt>Client GSTIN</dt><dd>{safeStr(detail.client_gstin) || "Unavailable"}</dd></div>
        <div><dt>Invoice date</dt><dd>{safeStr(detail.pr_invoice_date) || safeStr(detail.invoice_date) || "Unavailable"}</dd></div>
        <div><dt>Filing period</dt><dd>{filingMonth(detail.filing_period) || "Unavailable"}</dd></div>
        {scoredAt && <div><dt>Audit scored</dt><dd><time dateTime={scoredAt}>{new Date(scoredAt).toLocaleString()}</time></dd></div>}
      </dl>
    </section>
    <section className="ws-panel case-discrepancy" aria-label="Detected discrepancy">
      <div>
        <p className="ws-label">Detected discrepancy · {sourceLabel(detail.explanation_source)}</p>
        <p>{safeStr(detail.explanation) || "No discrepancy explanation recorded."}</p>
        {detail.recommended_action && <p className="ws-text"><strong>Reconciliation guidance</strong> · {detail.recommended_action}</p>}
      </div>
      <div className="ws-actions">
        <button type="button" className="df-button df-button-secondary" onClick={() => document.getElementById("invoice-ledgers")?.scrollIntoView({ block: "start" })}>Compare source values <ArrowDown size={14} aria-hidden="true" /></button>
        <button type="button" className="df-button df-button-secondary" onClick={() => handleQuickDraft("client")}>Draft for client review</button>
        <button type="button" className="df-button df-button-secondary" onClick={() => handleQuickDraft("vendor")}>{draftLabel}</button>
      </div>
    </section>
    {source !== "demo" && <InvoiceCase key={reconciliationId} reconciliationId={reconciliationId}
      vendorDraft={draftType === "vendor" && followUp ? draftText : ""} sandbox={sandbox} />}
    <section id="invoice-ledgers" className="ws-panel case-anchor" aria-labelledby="invoice-ledgers-title">
      <header className="ws-panel-heading"><div><h2 id="invoice-ledgers-title">Purchase Register vs GSTR-2B</h2><p className="ws-text">Recorded values for this invoice</p></div></header>
      {(missingRegister || missingStatement) && <p className="case-message" data-tone="warning">{missingRegister ? "No claimed entry in Purchase Register" : "No matching entry in the GSTR-2B records used for reconciliation"}</p>}
      <div className="ws-table-wrap" tabIndex={0} role="region" aria-label="Invoice source values">
        <table className="ws-table case-comparison-table">
          <thead><tr><th scope="col">Financial field</th><th className="ws-number" scope="col">Purchase Register (claimed)</th>
            <th className="ws-number" scope="col">GSTR-2B (available)</th></tr></thead>
          <tbody>{rows.map(([label, register, statement]) => <tr key={label}>
            <th scope="row">{label}</th><td className="ws-number">{missingRegister ? "—" : formatINR(register)}</td>
            <td className="ws-number">{missingStatement ? "—" : formatINR(statement)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <section ref={cdcRef} className="ws-panel case-anchor case-drafts" aria-labelledby="invoice-drafts-title">
      <header className="ws-panel-heading">
        <div><h2 id="invoice-drafts-title">Communication Drafting Center</h2><p className="ws-text">Prepare a draft for review. Drafting leaves delivery and CA approval separate.</p></div>
      </header>
      <div className="ws-panel-body case-draft-body">
        <div className="ws-actions">
          <button type="button" aria-pressed={draftType === "vendor"} onClick={() => handleSelectDraftType("vendor")}
            className={"df-button " + (draftType === "vendor" ? "ws-dark" : "df-button-secondary")}>{draftLabel}</button>
          <button type="button" aria-pressed={draftType === "client"} onClick={() => handleSelectDraftType("client")}
            className={"df-button " + (draftType === "client" ? "ws-dark" : "df-button-secondary")}>Draft Client Explanation</button>
          <div className="ws-actions case-language" role="group" aria-label="Draft language">
            <button type="button" aria-pressed={lang === "en"} onClick={() => handleToggleLang("en")}>English</button>
            <button type="button" aria-pressed={lang === "hi"} onClick={() => handleToggleLang("hi")}>हिन्दी (Hindi)</button>
          </div>
        </div>
        {!draftType ? <p className="ws-text">Select a draft type to get started.</p> : draftLoading ?
          <p className="case-message case-progress" role="status">Preparing draft…</p> : draftError ?
          <div className="case-message ws-actions" data-tone="error" role="alert"><span>Draft Generation Error: {safeStr(draftError)}</span>
            <button type="button" className="df-button df-button-secondary" onClick={() => fetchDraft(draftType, lang)}>Retry</button></div>
        : <>
          <div className="ws-actions case-draft-copy">
            <p className="ws-text">{sourceLabel(draftProvenance?.source)}{draftProvenance?.audience === "internal" && " · Internal review"} · Editable draft</p>
            <button type="button" onClick={handleCopyToClipboard} className="df-button df-button-secondary"><Copy size={14} aria-hidden="true" /> {copied ? "Copied!" : "Copy to Clipboard"}</button>
          </div>
          {copyError && <p role="alert" className="case-message" data-tone="error">{copyError}</p>}
          <textarea aria-label="Editable communication draft" value={draftText} onChange={event => setDraftText(event.target.value)}
            rows={8} className="ws-field ws-mono" placeholder="Draft content goes here..." />
          {speechEligible && (currentSpeechStatus?.ready ? (
            <PushToTalk onInsertDraft={text => setDraftText(prev => (prev ? `${prev.trimEnd()}\n\n${text}` : text))} />
          ) : (
            <div className="ws-actions">
              <p className="ws-text" role="status">
                Experimental · Draft-only local dictation: {currentSpeechStatus?.reason || 'Checking local dictation availability…'}
              </p>
              {currentSpeechStatus && <button type="button" className="df-button df-button-secondary"
                onClick={() => setSpeechRetry(value => value + 1)}>Retry dictation status</button>}
            </div>
          ))}
        </>}
      </div>
    </section>
  </div>;
}
