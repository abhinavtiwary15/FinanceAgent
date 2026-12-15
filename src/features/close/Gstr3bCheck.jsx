import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../shared/api';
import { formatPaise, taxHeads } from './gstr3b-check.mjs';

const sides = { portal: 'Portal auto-populated', reported: 'Return' };
const button = 'df-button df-button-secondary';
const missingReason = 'Record the reason for the difference before saving.';

export default function Gstr3bCheck({ periodId, record, canEdit, refresh }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const pending = useRef(null);
  const reasonErrorId = useId();
  const reasonAlert = useRef(null);
  const reasonError = error?.field === 'note';
  useEffect(() => {
    if (reasonError) reasonAlert.current?.focus();
  }, [error, reasonError]);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event) {
    event.preventDefault();
    if (pending.current) return;
    const data = new FormData(event.currentTarget);
    const amounts = side => Object.fromEntries(Object.keys(taxHeads).map(head => [head, data.get(`${side}-${head}`)]));
    const request = new AbortController();
    pending.current = request;
    setSaving(true);
    setError(null);
    try {
      const result = await api.saveGstr3bCheck(periodId, { portal: amounts('portal'), reported: amounts('reported'),
        return_status: data.get('return_status'), source_reference: data.get('source_reference'),
        note: data.get('note'), expected_revision: record?.revision ?? 0 }, request.signal);
      if (request.signal.aborted) return;
      if (result.error) {
        setError({ message: result.error, field: result.status === 422 && result.error === missingReason ? 'note' : null });
        if (result.status === 409) {
          setEditing(false);
          await refresh(request.signal);
        }
        return;
      }
      setEditing(false);
      await refresh(request.signal);
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  return <section aria-label="GSTR-3B cross-check" className="space-y-3">
    <h4 className="font-semibold">GSTR-3B Table 4(A)(5) cross-check</h4>
    <p>Compare the portal’s auto-populated figures with the draft or filed return for this client and period.</p>
    {error && !reasonError && <p role="alert">{error.message}</p>}
    {record ? <>
      <p>Reviewer-entered {record.return_status} return · {record.source_reference} · Recorded by {record.recorded_by}</p>
      <div className="ws-table-wrap"><table className="ws-table" aria-label="Recorded GSTR-3B figures">
        <thead><tr><th scope="col">Tax head</th><th scope="col">Portal auto-populated</th><th scope="col">Return</th><th scope="col">Return minus portal</th></tr></thead>
        <tbody>{record.entries.map(entry => <tr key={entry.head}>
          <th scope="row">{taxHeads[entry.head]}</th><td>{formatPaise(entry.portal_paise)}</td>
          <td>{formatPaise(entry.return_paise)}</td><td>{formatPaise(entry.difference_paise)}</td>
        </tr>)}</tbody>
      </table></div>
      {record.note && <p className="whitespace-pre-wrap">{record.note}</p>}
    </> : <p>No GSTR-3B figures recorded for this period.</p>}
    {canEdit && !editing && <button type="button" className={button} onClick={() => { setError(null); setEditing(true); }}>
      {record ? 'Update cross-check' : 'Record cross-check'}
    </button>}
    {canEdit && editing && <form onSubmit={submit} className="space-y-3" key={record?.revision ?? 0}>
      <div className="flex flex-wrap gap-3">
        <label>Return status<select name="return_status" className="ws-field block" defaultValue={record?.return_status ?? ''} required>
          <option value="" disabled>Choose status</option><option value="draft">Draft</option><option value="filed">Filed</option>
        </select></label>
        <label>Portal document reference<input name="source_reference" className="ws-field block" maxLength={160}
          defaultValue={record?.source_reference} required /></label>
      </div>
      <p>Enter rupees with up to two decimal places and use 0 for a zero figure.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{Object.entries(sides).map(([side, label]) =>
        <fieldset className="space-y-2" key={side}><legend>{label}</legend>
          {Object.entries(taxHeads).map(([head, name]) => {
            const saved = record?.entries.find(entry => entry.head === head);
            const value = side === 'portal' ? saved?.portal_paise : saved?.return_paise;
            return <label className="block" key={head}>{name}
              <input aria-label={`${label} ${name}`} name={`${side}-${head}`} className="ws-field block" inputMode="decimal"
                pattern={String.raw`-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?`} maxLength={16}
                defaultValue={value == null ? '' : (value / 100).toFixed(2)} required />
            </label>;
          })}
        </fieldset>)}</div>
      <div>
        <label className="block">Reason for differences
          <textarea name="note" className="ws-field block" maxLength={1000} defaultValue={record?.note}
            aria-invalid={reasonError || undefined} aria-describedby={reasonError ? reasonErrorId : undefined}
            onChange={() => { if (reasonError) setError(null); }} />
        </label>
        {reasonError && <p id={reasonErrorId} ref={reasonAlert} tabIndex={-1} role="alert" className="text-vermillion">{error.message}</p>}
      </div>
      <button type="submit" className="df-button ws-dark" disabled={saving}>{saving ? 'Saving…' : 'Save cross-check'}</button>
      <button type="button" className={button} disabled={saving} onClick={() => setEditing(false)}>Cancel</button>
    </form>}
  </section>;
}
