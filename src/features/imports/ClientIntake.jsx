import { useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';
import { brand } from '../../shared/brand.mjs';

const documentName = { pr: 'Purchase register', gstr2b: 'GSTR-2B statement' };
const button = 'border border-ink/40 px-3 py-2 font-semibold btn-outline-hover disabled:opacity-50';

export default function ClientIntake({ token }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    api.getClientIntake(token, controller.signal).then(result => {
      if (!controller.signal.aborted) { setState(result.data); setError(result.error); }
    });
    return () => active.current?.abort();
  }, [token]);

  async function submit(event, kind) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (!data.get('file')?.size || busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(null);
    const result = await api.receiveClientIntake(token, kind, data, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result.error) setError(result.error);
    else setState(current => ({ ...current, receipts: [...current.receipts.filter(item => item.kind !== kind), result.data] }));
  }

  return (
    <main className="mx-auto max-w-2xl p-5 md:p-10 space-y-4">
      <p className="text-sm font-semibold">{brand.name}</p>
      <h1 className="font-display text-3xl font-bold">Submit GST documents</h1>
      {!state && !error && <p role="status">Checking upload link…</p>}
      {error && <p role="alert" className="border border-vermillion p-3 text-vermillion">{error}</p>}
      {state && <>
        <p>GSTIN {state.client} · Filing period {state.period}</p>
        <p className="body-secondary">The firm reviews accepted files before using them for reconciliation. Each file can be up to 4 MiB.</p>
        {state.kinds.map(kind => {
          const receipt = state.receipts.find(item => item.kind === kind);
          return receipt ? <section key={kind} className="border border-ink/25 p-4">
            <h2 className="font-semibold">{documentName[kind]}</h2>
            <p role="status">Received · Receipt {receipt.import_id}</p>
            <p className="body-secondary">{receipt.status === 'staged' ? 'Awaiting firm review' : receipt.status === 'expired'
              ? 'This upload expired before review. Ask the firm for a new link.' : receipt.status.replaceAll('_', ' ')}</p>
          </section> : <form key={kind} onSubmit={event => submit(event, kind)} className="border border-ink/25 p-4 space-y-3">
            <label className="block font-semibold">{documentName[kind]}
              <input name="file" type="file" className="block w-full pt-2 font-normal" required disabled={busy}
                accept={kind === 'pr' ? '.csv,.xlsx,.xls' : '.json,.xlsx,.xls'} />
            </label>
            <button className={button} type="submit" disabled={busy}>Submit {documentName[kind]}</button>
          </form>;
        })}
      </>}
    </main>
  );
}
