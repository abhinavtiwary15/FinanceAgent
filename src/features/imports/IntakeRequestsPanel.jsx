import { useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';

const button = 'df-button df-button-secondary';
const labels = { pr: 'Purchase register', gstr2b: 'GSTR-2B statement' };

export default function IntakeRequestsPanel({ period, suggestedKinds = [] }) {
  const [data, setData] = useState(null);
  const [link, setLink] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const active = useRef(null);

  useEffect(() => {
    const request = new AbortController();
    active.current = request;
    api.getIntakeRequests(period.id, request.signal).then(result => {
      if (!request.signal.aborted) { setData(result.data); setError(result.error); }
    });
    return () => active.current?.abort();
  }, [period.id]);

  async function run(action, revokeId) {
    if (busy) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setError(null);
    const result = await action(request.signal);
    if (request.signal.aborted) return;
    if (result.error) setError(result.error);
    else {
      if (result.data.url) setLink(result.data);
      if (link?.id === revokeId) setLink(null);
      const latest = await api.getIntakeRequests(period.id, request.signal);
      if (request.signal.aborted) return;
      setData(latest.data);
      setError(latest.error);
    }
    setBusy(false);
  }

  return (
    <section aria-label="Document requests" className="border p-4 text-sm space-y-3" style={{ borderColor: 'var(--ws-border)' }}>
      <h3 className="font-semibold text-base">Client document requests</h3>
      {error && <p className="text-vermillion" role="alert">{error}</p>}
      {!data && !error && <p role="status">Loading requests…</p>}
      {data?.can_manage && <form className="space-y-2" onSubmit={event => {
        event.preventDefault();
        const kinds = new FormData(event.currentTarget).getAll('kinds');
        if (kinds.length) run(signal => api.createIntakeRequest(period.id, kinds, signal));
        else setError('Select at least one document.');
      }}>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="font-semibold mb-1">Documents to request</legend>
          {Object.entries(labels).map(([kind, label]) => <label key={kind}><input type="checkbox" name="kinds" value={kind}
            defaultChecked={suggestedKinds.includes(kind)} className="mr-2" />{label}</label>)}
        </fieldset>
        <button type="submit" className={button} disabled={busy}>Create upload link</button>
      </form>}
      {link && <label className="block">Upload link · Copy before leaving this panel
        <input className="ws-field block mt-1" readOnly value={link.url} onFocus={event => event.target.select()} />
      </label>}
      {data?.data.length > 0 && <ul className="divide-y divide-ink/10">{data.data.map(request => <li key={request.id} className="py-2 space-y-1">
        <p>{request.kinds.map(kind => labels[kind]).join(' and ')} · {request.revoked_at ? 'Revoked' :
          request.expires_at <= Date.now() ? 'Expired' : 'Expires ' + new Date(request.expires_at).toLocaleString()}</p>
        <ul>{request.kinds.map(kind => {
          const receipt = request.receipts.find(file => file.kind === kind);
          return <li key={kind}>{labels[kind]} · {receipt ? <a className="underline"
            href={`#/upload/${period.client_gstin}/${receipt.import_id}`}>
            {receipt.status === 'staged' ? 'Review received file' : 'View import receipt'}</a> : 'Awaiting file'}</li>;
        })}</ul>
        {data.can_manage && !request.revoked_at && request.expires_at > Date.now() && <button
          type="button" className={button} disabled={busy}
          onClick={() => run(signal => api.revokeIntakeRequest(period.id, request.id, signal), request.id)}>Revoke upload link</button>}
      </li>)}</ul>}
    </section>
  );
}
