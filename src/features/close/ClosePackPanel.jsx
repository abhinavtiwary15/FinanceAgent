import { useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';
import { downloadFile } from '../reports/exports.mjs';
import Gstr3bCheck from './Gstr3bCheck';

const button = 'df-button df-button-secondary';

export default function ClosePackPanel({ period, onSigned, canManage, onAssign }) {
  const [state, setState] = useState(null);
  const [operation, setOperation] = useState(null);
  const [error, setError] = useState(null);
  const [offset, setOffset] = useState(0);
  const controller = useRef(null);

  useEffect(() => {
    const request = new AbortController();
    api.getClosePack(period.id, request.signal).then(result => {
      if (!request.signal.aborted) setState(result);
    });
    return () => { request.abort(); controller.current?.abort(); };
  }, [period.id]);

  async function refresh(signal) {
    const next = await api.getClosePack(period.id, signal);
    if (!signal.aborted) { setState(next); setOffset(0); }
  }

  async function run(action, disposition, format = 'json') {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setError(null);
    setOperation(action);
    try {
      if (action === 'sign') {
        const result = await api.signClosePack(period.id, { digest: state.data.digest, disposition }, request.signal);
        if (!request.signal.aborted) {
          if (result.error) setError(result.error);
          if (result.data || [409, 412].includes(result.status)) {
            if (result.data) onSigned(result.data);
            await refresh(request.signal);
          }
        }
      } else {
        const result = await api.getSignedClosePack(period.id, action, request.signal);
        if (request.signal.aborted) return;
        if (result.error) throw new Error(result.error);
        if (!result.data) throw new Error('The signed close pack could not be loaded.');
        const filename = `FinAgent-close-${period.filing_period}-v${action}`;
        if (format === 'pdf') {
          const { renderSignedClosePack } = await import('./close-pack-pdf.mjs');
          const pdf = await renderSignedClosePack(result.data, request.signal);
          if (!request.signal.aborted) downloadFile(pdf, filename + '.pdf');
        } else {
          downloadFile(new Blob([JSON.stringify(result.data, null, 2)], { type: 'application/json' }), filename + '.json');
        }
      }
    } catch (failure) {
      if (!request.signal.aborted) setError(failure.message);
    } finally {
      if (!request.signal.aborted) setOperation(null);
      controller.current = null;
    }
  }

  const data = state?.data;
  const pack = data?.preview;
  const signedVersion = data?.versions[0];
  return (
    <section aria-label="Close pack" className="ws-panel ws-panel-body ws-close-pack space-y-3 text-sm">
      <h3 className="font-semibold text-base">Close pack</h3>
      {!state && <p role="status">Loading pack…</p>}
      {(error || state?.error) && <p role="alert" className="text-vermillion">{error || state.error}</p>}
      {data && <Gstr3bCheck periodId={period.id} record={data.gstr3b} canEdit={data.can_sign} refresh={refresh} />}
      {data && !pack && <p>Reconcile the latest register and statement to prepare a new pack.</p>}
      {pack && <>
        {signedVersion && <p role="status">{data.digest === signedVersion.digest
          ? `Current evidence matches signed version ${signedVersion.version}.`
          : `Current evidence differs from signed version ${signedVersion.version}. A CA needs to review this version.`}</p>}
        <p>{pack.row_count} source rows · {pack.summary.adjustments ?? 'Unavailable'} credits and adjustments · {pack.unresolved.length} unresolved items</p>
        {pack.coverage_qualification && <p role="status"><strong>Qualified working pack.</strong> {pack.coverage_qualification.description}.</p>}
        <ul>{pack.inputs.map(input => <li key={input.id}>
          {input.kind === 'pr' ? 'Purchase register' : 'GSTR-2B'} · {input.id}
          {input.report?.source_document && <div className="break-all">
            Original SHA-256 · {input.report.source_document.sha256}
            {' · '}<a className="ws-link" href={`#/upload/${period.client_gstin}/${input.id}`}>Open import receipt</a>
          </div>}
        </li>)}</ul>
        <details>
          <summary className="font-semibold">Reconciliation rows</summary>
          <ul className="my-2 divide-y divide-ink/10">{pack.rows.slice(offset, offset + 25).map((row, index) => <li
            key={row.reconciliation_id || index} className="py-1 break-words">
            {row.invoice_number || 'Unknown invoice'} · {row.flag_type || row.mismatch_type || 'Adjustment'} · PR {row.invoice_id || 'unavailable'} · 2B {row.gstr2b_id || 'unavailable'}
          </li>)}</ul>
          {pack.row_count > 25 && <nav aria-label="Pack rows" className="flex gap-2">
            <button type="button" className={button} disabled={offset === 0} onClick={() => setOffset(offset - 25)}>Previous rows</button>
            <button type="button" className={button} disabled={offset + 25 >= pack.row_count} onClick={() => setOffset(offset + 25)}>Next rows</button>
          </nav>}
        </details>
        {pack.cases.length > 0 && <details>
          <summary className="font-semibold">Case decisions and correspondence</summary>
          <ul className="mt-2 max-h-64 overflow-y-auto space-y-2">{pack.cases.map(work => <li key={work.id}>
            <p>{work.evidence.at(-1)?.record.invoice_number || 'Invoice case'} · {work.owner_user_id}</p>
            <ul className="pl-4">
              {work.signoffs.map(signoff => <li key={signoff.evidence_version}>Evidence {signoff.evidence_version} signed by {signoff.actor_user_id}</li>)}
              {work.messages.map(message => <li key={message.id}>
                <details><summary>{message.kind === 'first' ? 'First email' : 'Reminder'} · {message.state}</summary>
                  <p className="whitespace-pre-wrap">{message.body}</p></details>
              </li>)}
            </ul>
          </li>)}</ul>
        </details>}
        {pack.unresolved.length > 0 && <details>
          <summary className="font-semibold">Unresolved work to carry forward</summary>
          <ul className="mt-2 max-h-56 overflow-y-auto">{pack.unresolved.map(item => <li key={item.reconciliation_id}>
            {item.invoice_number || 'Unknown invoice'} · {item.reason} · {item.owner_user_id || 'unassigned'}
          </li>)}</ul>
        </details>}
        {data.can_sign && data.digest !== data.versions[0]?.digest &&
          <form className="space-y-2" onSubmit={event => {
            event.preventDefault();
            run('sign', new FormData(event.currentTarget).get('disposition') || '');
          }}>
            {(pack.unresolved.length > 0 || pack.coverage_qualification) && <label className="block">
              {pack.coverage_qualification ? 'Decision for excluded rows and outstanding work' : 'Carry-forward decision'}
              <textarea name="disposition" required maxLength={1000} className="ws-field block" />
            </label>}
            <button className="df-button ws-dark" type="submit" disabled={Boolean(operation)}>
              {pack.coverage_qualification ? 'Sign qualified pack' : 'Sign this version'}
            </button>
          </form>}
        {!data.can_sign && !period.reviewer_user_id && data.digest !== data.versions[0]?.digest &&
          <div className="border border-brass/50 bg-ink-5 p-3 space-y-2">
            <p>Assign a CA reviewer before signing this close pack.</p>
            {canManage && onAssign && <button type="button" className={button} onClick={onAssign}>Assign reviewer</button>}
          </div>}
      </>}
      {data?.versions.length > 0 && <ul className="space-y-2">{data.versions.map(version => <li key={version.version}
        className="flex flex-wrap items-center gap-3">
        <span>Version {version.version} signed by {version.signer} · {new Date(version.signed_at).toLocaleString()}</span>
        <button type="button" className={button} disabled={Boolean(operation)}
          onClick={() => run(version.version)}>Download version {version.version} JSON</button>
        <button type="button" className={button} disabled={Boolean(operation)}
          onClick={() => run(version.version, null, 'pdf')}>Download version {version.version} PDF</button>
      </li>)}</ul>}
    </section>
  );
}
