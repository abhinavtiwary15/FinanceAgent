import { useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';
import FirmMemoryPanel from './FirmMemoryPanel';
import IntakeRequestsPanel from '../imports/IntakeRequestsPanel';
import { pageHash } from '../../shared/routes.mjs';
import { ArrowRight, Check, FileText, GitBranch, LockKeyhole, RefreshCw } from 'lucide-react';
import { formatCount, formatINR, reconciliationLabel } from '../../shared/FinancialView';
import { useAppData } from '../../shared/AppDataContext';
import { useScopedData } from '../../shared/useScopedData';

const statusLabels = {
  open: 'Open',
  awaiting_ca_signoff: 'Awaiting CA sign-off',
  closed: 'Closed',
};

function Evidence({ label, entry }) {
  const { record, version } = entry;
  return (
    <section className="case-evidence-card">
      <h4>{label} · Version {version}</h4>
      <dl className="case-evidence-facts">
        <div><dt className="inline font-semibold">Result </dt><dd className="inline">{record.case_resolution === 'duplicate_removed'
          ? 'Duplicate removed. Remaining claim matches the statement.'
          : (record.mismatch_type || record.flag_type || 'Unavailable').replaceAll('_', ' ')}</dd></div>
        <div><dt className="inline font-semibold">Purchase row </dt><dd className="inline">{record.invoice_id || 'Unavailable'}</dd></div>
        <div><dt className="inline font-semibold">Statement row </dt><dd className="inline">{record.gstr2b_id || 'No matched row'}</dd></div>
        {record.purchase_import_id && <div><dt className="inline font-semibold">Register receipt </dt><dd className="inline">{record.purchase_import_id}</dd></div>}
        {record.statement_import_id && <div><dt className="inline font-semibold">Statement receipt </dt><dd className="inline">{record.statement_import_id}</dd></div>}
      </dl>
    </section>
  );
}

const mailStates = { queued: 'Queued', sending: 'Sending', sent: 'Sent', canceled: 'Canceled', needs_review: 'Needs review' };
const outreachEligible = new Set(['MISSING_IN_2B', 'AMOUNT_MISMATCH', 'TIMING_DIFFERENCE']);
const agentActions = {
  request_statement: 'Request the filing-period statement',
  request_corrected_source: 'Request a corrected source document',
  prepare_outreach: 'Prepare vendor outreach for approval',
  wait_for_statement: 'Await fresh statement evidence',
  request_ca_review: 'Request CA sign-off',
  assign_internal_review: 'Refer to the internal preparer',
  escalate: 'Escalate for manual review',
};
const documentLabels = { pr: 'Purchase Register', gstr2b: 'GSTR-2B statement' };

function OutreachToolResult({ result }) {
  return (
    <span>First email {result.first_email === 'recorded_externally' ? 'recorded from the firm mailbox' : mailStates[result.first_email]?.toLowerCase() || 'unavailable'} ·
      {' '}Reminder {mailStates[result.reminder]?.toLowerCase() || 'unavailable'} ·
      {' '}{result.supplier_replied ? 'Supplier reply recorded' : 'No supplier reply recorded'}
      {result.approval_withdrawn && ' · Approval withdrawn'}
      {result.approval_expired && ' · Approval expired'}
      {result.response_window_closed && ' · Response window closed'}
      {result.delivery_needs_review && ' · Delivery needs review'}</span>
  );
}

function CaseTimeline({ timeline }) {
  if (!timeline?.events.length) return null;
  const eventLabels = {
    case_opened: 'Case opened', evidence_refreshed: 'Evidence refreshed',
    replacement_evidence_linked: 'Replacement evidence linked', case_signed: 'CA signed the case',
    duplicate_removal_verified: 'Duplicate removal verified',
    case_assigned: 'Case handed off', outreach_approved: 'Outreach approved', outreach_withdrawn: 'Outreach withdrawn',
    supplier_reply: 'Supplier reply recorded', outreach_escalated: 'Outreach escalated', investigation_recorded: 'Investigation recorded',
    manual_supplier_contact: 'Contact recorded from firm mailbox', manual_supplier_reply: 'Reply recorded from firm mailbox',
  };
  return (
    <details className="case-disclosure case-history">
      <summary>Case event history</summary>
      {timeline.total > timeline.events.length && <p>Showing the latest {timeline.events.length} of {timeline.total} events.</p>}
      <ol className="case-event-list">
        {timeline.events.map(event => <li key={event.event_number}>
          <p>{event.kind === 'outreach_state'
            ? `${event.details.message_kind === 'first' ? 'First email' : 'Reminder'} · ${mailStates[event.details.state] || String(event.details.state || 'Unknown').replaceAll('_', ' ')}`
            : eventLabels[event.kind] || event.kind.replaceAll('_', ' ')}</p>
          <p className="body-secondary">
            <time dateTime={event.recorded_at}>{new Date(event.recorded_at).toLocaleString()}</time>
            {event.actor_user_id && ` · ${event.actor_user_id === 'system:case-agent' ? 'Case worker' : event.actor_user_id}`}
            {event.details.evidence_version && ` · Evidence version ${event.details.evidence_version}`}
            {event.details.steps?.length > 0 && ` · ${event.details.steps.length} step(s)`}
            {event.details.reason && ` · ${event.details.reason.replaceAll('_', ' ')}`}
            {event.details.reference && ` · ${event.details.reference}`}
          </p>
        </li>)}
      </ol>
    </details>
  );
}

function ManualCorrespondence({ history, allowContact, canRecord, busy, save }) {
  const kind = history.contact ? 'reply' : 'contact';
  const canAdd = canRecord && (kind === 'contact' ? allowContact : !history.reply);
  return <section className="case-delivery" aria-label="Supplier correspondence">
    <header className="case-module-heading"><div><h3>Supplier correspondence</h3>
      <p>Record contact and replies handled in the firm mailbox.</p></div></header>
    {history.contact && <p>Contact recorded by {history.contact.actor_user_id} · {history.contact.reference}</p>}
    {history.reply && <p>Reply recorded by {history.reply.actor_user_id} · {history.reply.reference}</p>}
    {canAdd && <form key={kind} onSubmit={event => {
      event.preventDefault();
      save({ kind, reference: new FormData(event.currentTarget).get('reference') });
    }}>
      <label className="ws-field-group"><span className="ws-label">Mailbox reference</span>
        <input name="reference" className="ws-field" required maxLength={200} disabled={busy} /></label>
      <button type="submit" className="df-button df-button-secondary" disabled={busy}>
        {kind === 'contact' ? 'Record supplier contact' : 'Record supplier reply'}
      </button>
    </form>}
  </section>;
}

function OutreachForm({ busy, button, vendorDraft, contact, approve, sandbox, simulated }) {
  const [firstBody, setFirstBody] = useState(() => sandbox ? vendorDraft : '');
  const [formError, setFormError] = useState('');
  const due = sandbox ? new Date(sandbox.clock + 120000) : null;
  const localDue = due && new Date(due.valueOf() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  return (
    <form className="case-approval-form" onSubmit={event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      const parsedDue = Date.parse(String(data.reminder_at || ''));
      if (!Number.isFinite(parsedDue)) {
        setFormError('Enter a valid reminder date and time.');
        return;
      }
      setFormError('');
      approve({ ...data, reminder_at: new Date(parsedDue).toISOString() });
    }}>
      {formError && <p className="df-notice" data-tone="error" role="alert">{formError}</p>}
      <header className="case-module-heading">
        <div><h3>Vendor outreach</h3><p>Review the exact email and one reminder before either can be queued.</p></div>
        <span className="ws-status" data-tone="warning">CA approval required</span>
      </header>
      {simulated && <p className="case-simulated">Synthetic demo · Messages are processed in a simulated mailbox.</p>}
      <div className="case-approval-fields">
      <label className="block">Supplier test email<input required name="recipient" type="email" maxLength={254}
        defaultValue={contact?.active ? contact.value : sandbox?.recipient || ''} readOnly={Boolean(contact?.active)} className="ws-field block" /></label>
      <label className="block">Subject<input required name="subject" maxLength={150} defaultValue={sandbox ? 'Fixture invoice follow-up' : ''} className="ws-field block" /></label>
      </div>
      <label className="block">First message<textarea required name="first_body" maxLength={3000} rows={4}
        value={firstBody} onChange={event => setFirstBody(event.target.value)} className="ws-field block" /></label>
      {vendorDraft && <button type="button" className={button} onClick={() => setFirstBody(vendorDraft)}>Use vendor draft</button>}
      <label className="block">Reminder message<textarea required name="reminder_body" maxLength={3000} rows={3}
        defaultValue={sandbox ? 'Following up on the invoice in our first message.' : ''} className="ws-field block" /></label>
      <label className="block">Reminder time <span className="ws-text">(device time zone)</span><input required name="reminder_at" type="datetime-local" defaultValue={localDue || ''} className="ws-field block" /></label>
      <button type="submit" className="df-button ws-dark" disabled={busy}><LockKeyhole size={14} aria-hidden="true" /> Approve both messages</button>
    </form>
  );
}

const plannerLabels = { gemini: 'Gemini planner', fixture: 'Scripted fixture planner', scripted: 'Scripted fixture planner', rules: 'Rule-based planner', 'local-model': 'Local model planner', mixed: 'Local model and rules' };
const provenanceLabels = { gemini: 'Gemini', fixture: 'Scripted', scripted: 'Scripted', rules: 'Rule-based', 'local-model': 'Local model' };
const legacyLocalProvenance = 'Local model label recorded before correction. Step provenance unverified.';
const toolLabels = { inspect_statement: 'Inspect statement coverage', compare_invoice: 'Compare invoice records', inspect_outreach: 'Check outreach status',
  get_case_summary: 'Read case summary', get_vendor_history: 'Review vendor history', get_prior_period_status: 'Check prior filing periods', propose_next_action: 'Propose next action' };

function recordedSteps(investigation) {
  if (investigation.steps?.length) return investigation.steps;
  return (investigation.trace || []).map((entry, index) => ({ ...entry, step: index + 1, source: investigation.source }));
}

function StepFacts({ entry }) {
  const result = entry.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  if (entry.tool === 'inspect_outreach') return <p className="case-step-facts"><OutreachToolResult result={result} /></p>;
  const yesNo = value => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : null;
  const count = value => Number.isFinite(value) ? formatCount(value) : null;
  let rows;
  switch (entry.tool) {
    case 'inspect_statement': rows = [['Filing period', result.period], ['Statement covers period', yesNo(result.covered)]]; break;
    case 'compare_invoice': rows = [['Reconciliation result', reconciliationLabel(result.result)], ['Paired source rows', yesNo(result.matched_source_rows)],
      ['Duplicate removal verified', result.duplicate_removed ? 'Yes' : null]]; break;
    case 'get_case_summary': rows = [['Case status', statusLabels[result.case_status]], ['Evidence version', count(result.evidence_version)],
      ['ITC at risk', result.itc_at_risk == null ? null : formatINR(result.itc_at_risk)], ['Approved contact', yesNo(result.has_approved_contact)],
      ['Active playbook', yesNo(result.has_active_playbook)], ['Filing period', result.filing_period], ['Result', reconciliationLabel(result.mismatch_type)]]; break;
    case 'get_vendor_history': rows = [['Invoices', count(result.total_invoices)], ['Clean matches', count(result.clean_matches)],
      ['Mismatches', count(result.mismatches)], ['Missing in GSTR-2B', count(result.missing_in_2b)],
      ['Amount mismatches', count(result.amount_mismatches)], ['Timing differences', count(result.timing_differences)], ['Duplicate claims', count(result.duplicate_claims)]]; break;
    case 'get_prior_period_status': rows = [['Earlier cases', count(result.prior_cases)], ['Open in prior period', yesNo(result.open_in_prior_period)],
      ['Latest prior period', result.latest_prior_period], ['Latest prior status', statusLabels[result.latest_status]]]; break;
    default: rows = [['Recorded proposal', agentActions[result.recommended_action || entry.args?.action || entry.tool]]];
  }
  const facts = rows.filter(([, value]) => value != null && value !== '');
  if (!facts.length) return null;
  return <dl className="case-step-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function InvestigationTrace({ investigation }) {
  const steps = recordedSteps(investigation);
  if (!steps.length) return <p className="ws-text">This investigation has no recorded tool results.</p>;
  return <details className="case-disclosure case-tool-results" open>
    <summary>Tool results</summary>
    <ol className="case-trace" aria-label="Recorded investigation steps">{steps.map((entry, index) => {
      const proposed = entry.tool === 'propose_next_action' || Boolean(agentActions[entry.tool]);
      return <li key={entry.step + ':' + entry.tool} className="case-trace-step" data-kind={proposed ? 'proposal' : 'evidence'} style={{ '--step-index': index }}>
        <span className="case-step-node" aria-hidden="true">{String(entry.step).padStart(2, '0')}</span>
        <div className="case-step-content">
          <header>
            <div><p className="ws-label">Step {entry.step} · {proposed ? 'Proposed action' : 'Evidence check'}</p>
              <h4>{toolLabels[entry.tool] || agentActions[entry.tool] || entry.tool.replaceAll('_', ' ')}</h4></div>
            <span className="case-provenance">{entry.source === 'local-model' && investigation.planner_provenance_version !== 1 ? legacyLocalProvenance : (provenanceLabels[entry.source] || 'Source unavailable')}</span>
          </header>
          <p className="case-tool-id ws-mono">{entry.tool}</p>
          {entry.fallback_reason && <p className="case-step-fallback">Fallback: {entry.fallback_reason.replaceAll('_', ' ').toLowerCase()}</p>}
          {entry.summary && <p className="case-recorded-summary">{entry.summary}</p>}
          <StepFacts entry={entry} />
        </div>
      </li>;
    })}</ol>
  </details>;
}

export default function InvoiceCase({ reconciliationId, vendorDraft, sandbox }) {
  const { session } = useAppData();
  const hostedReadOnly = session?.imports_enabled === false;
  const request = useRef(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [invoiceCase, setInvoiceCase] = useState(null);
  const [busy, setBusy] = useState(!hostedReadOnly);
  const [error, setError] = useState(null);
  const [canOpen, setCanOpen] = useState(false);
  const [showIntake, setShowIntake] = useState(false);

  useEffect(() => {
    if (hostedReadOnly) return;
    const controller = new AbortController();
    request.current = controller;
    api.getInvoiceCase(reconciliationId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setInvoiceCase(result.data);
      setCanOpen(result.status === 404);
      if (result.status !== 404) setError(result.error);
      setBusy(false);
    });
    return () => request.current?.abort();
  }, [hostedReadOnly, reconciliationId]);

  const waiting = ['request_statement', 'wait_for_statement', 'request_corrected_source'].includes(invoiceCase?.investigation?.action) ||
    invoiceCase?.outreach?.messages.some(message => ['queued', 'sending'].includes(message.state));
  useEffect(() => {
    if (!waiting || busy) return;
    let poll;
    const timer = setInterval(async () => {
      if (poll) return;
      const controller = new AbortController();
      poll = controller;
      const result = await api.getInvoiceCase(reconciliationId, controller.signal);
      if (!controller.signal.aborted && result.data) setInvoiceCase(result.data);
      poll = null;
    }, 10000);
    return () => { clearInterval(timer); poll?.abort(); };
  }, [waiting, busy, reconciliationId]);

  async function run(action, label = 'Updating case…') {
    const controller = new AbortController();
    request.current = controller;
    setPendingAction(label);
    setBusy(true);
    setError(null);
    const result = await action(controller.signal);
    if (controller.signal.aborted) return;
    if (result.data) setInvoiceCase(result.data);
    if (result.error) setError(result.error);
    if (result.code === 'CASE_EVIDENCE_CHANGED') {
      const latest = await api.getInvoiceCase(reconciliationId, controller.signal);
      if (controller.signal.aborted) return;
      if (latest.data) setInvoiceCase(latest.data);
    }
    setBusy(false);
    setPendingAction(null);
  }

  const button = 'df-button df-button-secondary';
  const investigation = invoiceCase?.investigation?.evidence_version === invoiceCase?.evidence_version
    ? invoiceCase?.investigation : null;
  const documentRequest = investigation?.document_request;
  const requestedKinds = documentRequest?.kinds ?? (investigation?.action === 'request_statement' ? ['gstr2b'] : []);
  const latest = invoiceCase?.evidence.at(-1);
  const simulated = session.mode === 'open' || Boolean(session.agent_sandbox);
  const packScope = invoiceCase?.status === 'closed' ? invoiceCase.close_period_id : null;
  const closePack = useScopedData(packScope, signal => packScope ? api.getClosePack(packScope, signal) : Promise.resolve({}));
  const signedPack = closePack.data?.versions?.[0];
  if (hostedReadOnly) {
    return (
      <section id="invoice-case" aria-label="Reconciliation case" className="ws-panel case-workspace">
        <header className="ws-panel-heading case-module-heading">
          <div><h2>Reconciliation Case</h2><p>Case workflows require a writable server.</p></div>
        </header>
        <p role="status" className="case-message">Case investigation, vendor outreach, and CA sign-off require a writable Node and Python server. This hosted deployment shows read-only BigQuery reconciliation views.</p>
      </section>
    );
  }

  return (
    <section id="invoice-case" aria-label="Reconciliation case" aria-busy={busy} className="ws-panel case-workspace">
      <header className="ws-panel-heading case-module-heading">
        <div><h2>Reconciliation Case</h2><p>Evidence, investigation and approval for this invoice.</p></div>
        {invoiceCase && <p className="case-case-status"><span className="ws-status" data-tone={invoiceCase.status === "closed" ? "success" : invoiceCase.status === "awaiting_ca_signoff" ? "warning" : "info"}>{statusLabels[invoiceCase.status]}</span>
          {" · Owner "}{invoiceCase.owner_user_id}</p>}
      </header>
      {error && <p role="alert" className="case-message" data-tone="error">{error}</p>}
      {busy && <p role="status" className="case-message case-progress">{pendingAction || "Loading case…"}</p>}
      {!invoiceCase && canOpen && <div className="case-open-state"><p className="ws-text">No case has been opened for this invoice.</p>
        <button type="button" className="df-button ws-dark" disabled={busy}
          onClick={() => run(signal => api.openInvoiceCase(reconciliationId, signal))}>Open case</button></div>}
      {invoiceCase && <>
        <div className="case-action-strip ws-actions">
          {invoiceCase.status !== "closed" && <button type="button" className="df-button ws-dark" disabled={busy}
            onClick={() => run(signal => api.investigateCase(invoiceCase.id, signal), "Running evidence checks…")}><GitBranch size={15} aria-hidden="true" /> Investigate case</button>}
          <button type="button" className={button} disabled={busy}
            onClick={() => run(signal => api.refreshCaseEvidence(invoiceCase.id, invoiceCase.evidence_version, signal), "Refreshing evidence…")}><RefreshCw size={14} aria-hidden="true" /> Refresh evidence</button>
          {invoiceCase.can_sign_off && invoiceCase.status === "awaiting_ca_signoff" &&
            <button type="button" className="df-button ws-dark" disabled={busy}
              onClick={() => run(signal => api.signOffCase(invoiceCase.id, invoiceCase.evidence_version, signal), "Recording CA sign-off…")}><Check size={15} aria-hidden="true" /> Sign off and close</button>}
        </div>
        <div className="case-review-grid">
          <section className="case-investigation" aria-labelledby="case-investigation-title">
            <header className="case-module-heading">
              <div><h3 id="case-investigation-title">Investigation</h3><p>{investigation ? (investigation.source === "local-model" && investigation.planner_provenance_version !== 1 ? legacyLocalProvenance : (plannerLabels[investigation.source] || "Planner source unavailable")) + " · Evidence version " + investigation.evidence_version : "Evidence checks and recorded tool activity"}</p></div>
              {investigation && <span className="ws-status" data-tone="info">{recordedSteps(investigation).length} recorded steps</span>}
            </header>
            {investigation ? <>
              <div className="case-recommendation">
                <p className="ws-label">Proposed next action</p>
                <p><strong>{agentActions[investigation.action] || "Action unavailable"}</strong></p>
                {investigation.action === "assign_internal_review" && latest?.record.mismatch_type === "DUPLICATE_CLAIM" &&
                  <p>Check the extra claim and upload a corrected Purchase Register for the same filing period.</p>}
                {investigation.memory && <p>Playbook revision {investigation.memory.revision} · Approved by {investigation.memory.approved_by}</p>}
                {requestedKinds.length > 0 && <>
                  <p>Request the {requestedKinds.map(kind => documentLabels[kind]).join(" and ")} for {documentRequest?.filing_period || "the confirmed filing period"}.</p>
                  {invoiceCase.close_period_id && <button type="button" className={button} aria-expanded={showIntake}
                    onClick={() => setShowIntake(value => !value)}>{showIntake ? "Hide document requests" : "Open document requests"}</button>}
                  {showIntake && invoiceCase.close_period_id &&
                    <IntakeRequestsPanel key={requestedKinds.join(",")} suggestedKinds={requestedKinds}
                      period={{ id: invoiceCase.close_period_id, client_gstin: invoiceCase.client_gstin }} />}
                </>}
              </div>
              <InvestigationTrace key={investigation.id || investigation.evidence_version} investigation={investigation} />
            </> : <p className="case-message">{invoiceCase.investigation ? "This evidence version has no current investigation. Earlier activity remains in case history."
              : "No investigation has been recorded for this evidence version."}</p>}
          </section>
          <aside className="case-review-context" aria-label="Evidence and approval context">
            <header className="case-module-heading"><div><h3>Evidence record</h3><p>Current version {invoiceCase.evidence_version}</p></div><FileText size={16} aria-hidden="true" /></header>
            {invoiceCase.duplicate_evidence_stale && <p role="status" className="case-message">The source files changed. Review the latest imports before confirming the duplicate removal.</p>}
            {invoiceCase.evidence[0] && <Evidence label="Original evidence" entry={invoiceCase.evidence[0]} />}
            {invoiceCase.evidence_version > 1 && latest && <Evidence label="Latest evidence" entry={latest} />}
            {invoiceCase.reconciliation_id && invoiceCase.reconciliation_id !== reconciliationId &&
              <a className="ws-link" href={pageHash("invoice", invoiceCase.reconciliation_id)}>Open the latest reconciliation record <ArrowRight size={13} aria-hidden="true" /></a>}
            {!invoiceCase.duplicate_evidence_stale && latest?.record.canonical_reconciliation_id &&
              <a className="ws-link" href={pageHash("invoice", latest.record.canonical_reconciliation_id)}>Open the matching claim kept in the register</a>}
            <section className="case-decision">
              <div className="case-module-heading"><h3>Human review</h3><LockKeyhole size={15} aria-hidden="true" /></div>
              <p>CA approval is required before outreach is queued. A CA must review and sign the evidence to close the case.</p>
              {invoiceCase.status === "awaiting_ca_signoff" && <p className="ws-status" data-tone="warning">Evidence ready for CA sign-off</p>}
              {invoiceCase.signoffs.length > 0 && <ul>{invoiceCase.signoffs.map(signoff => <li key={signoff.evidence_version}>
                Version {signoff.evidence_version} signed by {signoff.actor_user_id} on {new Date(signoff.signed_at).toLocaleString()}
              </li>)}</ul>}
              {invoiceCase.close_period_id && <div className="case-pack-context">
                {packScope && !closePack.loading && !closePack.error && <p>{signedPack ? "Signed close pack · Version " + signedPack.version : "No signed close pack recorded for this period."}</p>}
                <a className="ws-link" href={pageHash("close")}>Review period close packs <ArrowRight size={13} aria-hidden="true" /></a>
              </div>}
            </section>
          </aside>
        </div>
        <div className="case-operational-history">
        <CaseTimeline timeline={invoiceCase.timeline} />
        {invoiceCase.handoffs?.length > 0 && <details className="case-disclosure">
          <summary>Recent handoffs</summary>
          <ul>{invoiceCase.handoffs.map((handoff, index) => <li key={`${handoff.changed_at}-${handoff.actor_user_id}-${handoff.next_owner}-${index}`}>{handoff.actor_user_id} assigned {handoff.next_owner} · {handoff.note}</li>)}</ul>
        </details>}
        <FirmMemoryPanel memory={invoiceCase.memory} canEdit={invoiceCase.can_sign_off} busy={busy}
          save={record => run(signal => api.updateCaseMemory(invoiceCase.id, record, signal))} />
        {invoiceCase.manual_correspondence && (invoiceCase.manual_correspondence.contact || outreachEligible.has(latest?.record.mismatch_type)) &&
          <ManualCorrespondence history={invoiceCase.manual_correspondence} allowContact={outreachEligible.has(latest?.record.mismatch_type)}
            canRecord={invoiceCase.can_record_correspondence} busy={busy} save={record =>
              run(signal => api.recordCaseCorrespondence(invoiceCase.id, { ...record, expected_version: invoiceCase.evidence_version }, signal))} />}
        {invoiceCase.outreach && <section className="case-delivery">
          <header className="case-module-heading"><div><h3>Vendor outreach</h3><p>Approved correspondence and reminder status</p></div>{simulated && <span className="ws-status" data-tone="info">Simulated mailbox</span>}</header>
          <p>{invoiceCase.outreach.recipient} · {invoiceCase.outreach.subject} · Approved by {invoiceCase.outreach.approved_by}</p>
          {invoiceCase.outreach.contact_revision > 0 && <p>Approved supplier contact revision {invoiceCase.outreach.contact_revision}</p>}
          <ul className="case-delivery-list">{invoiceCase.outreach.messages.map(message => <li key={message.id}>
            <p><strong>{message.kind === 'first' ? 'First email' : 'Reminder'}</strong> · {mailStates[message.state] || String(message.state).replaceAll('_', ' ')} · {new Date(message.due_at).toLocaleString()}</p>
            <details><summary>Approved message</summary><p className="whitespace-pre-wrap">{message.body}</p></details>
          </li>)}</ul>
          {invoiceCase.outreach.reply_id && <p>Supplier reply received.{invoiceCase.status === 'open' && ' A fresh statement is needed to verify a correction.'}</p>}
          {invoiceCase.outreach.escalated_at && <p>No reply after the reminder. The case needs CA review.</p>}
          {invoiceCase.outreach.messages.some(message => message.reason === 'approval_window_expired') &&
            <p>The approval expired before the first email was sent. Both messages were canceled.</p>}
          {invoiceCase.outreach.withdrawn_at && <p>Approval withdrawn.</p>}
          {invoiceCase.can_sign_off && invoiceCase.outreach.messages.some(message => message.state === 'queued') &&
            <button type="button" className={button} disabled={busy}
              onClick={() => run(signal => api.withdrawCaseOutreach(invoiceCase.id, signal))}>Withdraw outreach approval</button>}
        </section>}
        {invoiceCase.outreach === null && invoiceCase.can_sign_off &&
          outreachEligible.has(invoiceCase.evidence.at(-1).record.mismatch_type) &&
          <OutreachForm key={invoiceCase.memory?.contact?.revision ?? 0} busy={busy} button={button} contact={invoiceCase.memory?.contact} simulated={simulated}
            sandbox={sandbox?.target_reconciliation_id === reconciliationId ? sandbox : null}
            vendorDraft={vendorDraft || (invoiceCase.investigation?.evidence_version === invoiceCase.evidence_version
              ? invoiceCase.investigation.draft : '')} approve={approval =>
            run(signal => api.approveCaseOutreach(invoiceCase.id,
              { ...approval, expected_version: invoiceCase.evidence_version }, signal))} />}
        </div>
      </>}
    </section>
  );
}
