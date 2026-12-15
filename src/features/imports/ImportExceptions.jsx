import { useEffect, useState } from 'react';
import { api } from '../../shared/api';
import { useAppData } from '../../shared/AppDataContext';
import { WorkspaceHeader } from '../../shared/FinancialView';
import { pageHash } from '../../shared/routes.mjs';

const button = 'df-button df-button-secondary';

export default function ImportExceptions() {
  const appData = useAppData();
  const isDemo = appData?.source === 'demo';
  const hostedReadOnly = Boolean(appData) && !isDemo && appData.session?.imports_enabled === false;
  const waitingForSource = Boolean(appData) && !appData.prefetchDone;
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (waitingForSource || isDemo || hostedReadOnly) return;
    const controller = new AbortController();
    api.getImportExceptions(offset, controller.signal).then(value => {
      if (!controller.signal.aborted) setResult({ ...value, offset });
    });
    return () => controller.abort();
  }, [offset, waitingForSource, isDemo, hostedReadOnly]);

  const current = !waitingForSource && result?.offset === offset ? result : null;
  return <div className="ws-page ws-secondary ws-import-exceptions">
    <WorkspaceHeader title="Import Exceptions" description="Inspect quarantined or failed imports and open the corresponding receipt.">
      <a href={pageHash('close')} className={button}>Back to close board</a>
    </WorkspaceHeader>
    {isDemo ? (
      <p role="status" className="ws-panel ws-state">Import exceptions are not available in demo mode.</p>
    ) : hostedReadOnly ? (
      <p role="status" className="ws-panel ws-state">Import exceptions require a writable server with durable SQLite storage. This hosted deployment shows read-only BigQuery views.</p>
    ) : <>
      {!current && <p role="status">Loading import exceptions…</p>}
      {current?.error && <p role="alert" className="text-vermillion">{current.error}</p>}
      {current?.data && <>
        {!current.data.data.length && <p>No import exceptions on this page.</p>}
        <ul className="space-y-2">{current.data.data.map(item => <li key={item.import_id} className="ws-panel ws-panel-body ws-exception-item">
          <div className="ws-actions"><h2 className="font-semibold">{item.kind === "pr" ? "Purchase register" : "GSTR-2B"}</h2><span className="ws-status" data-tone={item.status === "quarantined" ? "warning" : "critical"}>{item.status}</span></div>
          <p className="ws-text ws-mono">{item.client_gstin} · {item.filing_period || "Unknown filing period"}</p>
          <p>{item.error || item.first_issue || 'See the import receipt for the checks and totals.'}</p>
          <a className="ws-link" href={`#/upload/${item.client_gstin}/${item.import_id}`}>Review import receipt</a>
        </li>)}</ul>
        {(offset > 0 || current.data.next_offset !== null) && <nav aria-label="Import exception pages" className="flex gap-2">
          <button className={button} type="button" disabled={!offset} onClick={() => setOffset(offset - 25)}>Previous</button>
          <button className={button} type="button" disabled={current.data.next_offset === null}
            onClick={() => setOffset(current.data.next_offset)}>Next</button>
        </nav>}
      </>}
    </>}
  </div>;
}
