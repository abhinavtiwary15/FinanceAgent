import { useEffect, useRef, useState } from 'react';
import { api } from '../../shared/api';
import { pageHash } from '../../shared/routes.mjs';

export default function AgentSandbox({ state, onState }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const active = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    api.getAgentSandbox(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.error) setError(result.error);
      else onState(result.data, false);
    });
    return () => active.current?.abort();
  }, [onState]);

  async function run(action) {
    const controller = new AbortController();
    active.current = controller;
    setError(null);
    setBusy(true);
    const result = await api.runAgentSandbox(action, controller.signal);
    if (controller.signal.aborted) return;
    if (result.error) setError(result.error);
    else onState(result.data, true);
    setBusy(false);
  }

  const button = 'df-button df-button-secondary';
  return (
    <aside aria-label="Synthetic demo controls" className="case-sandbox ws-panel mb-4 p-3 space-y-2">
      <p className="font-bold">SYNTHETIC DEMO · Scripted planner and simulated mailbox</p>
      {error && <p role="alert" className="text-vermillion">{error}</p>}
      {state && <>
        <p className="text-sm">Fixture clock {new Date(state.clock).toLocaleString()} ·
          {' '}{state.sent.filter(item => item.kind === 'first').length} first emails ·
          {' '}{state.sent.filter(item => item.kind === 'reminder').length} reminders ·
          {' '}{state.worker_generation > 1 ? `Worker restarted · Run ${state.worker_generation}` : 'Worker running'}</p>
        <div className="flex flex-wrap gap-2">
          <a className={button} href={pageHash('invoice', state.target_reconciliation_id)}>Open supplier case</a>
          <button className={button} type="button" disabled={busy} onClick={() => run('tick')}>Process queued actions</button>
          <button className={button} type="button" disabled={busy || !state.sent.length} onClick={() => run('restart')}>Restart demo worker</button>
          <button className={button} type="button" disabled={busy || state.replied || !state.sent.length}
            onClick={() => run('reply')}>Simulate supplier reply</button>
          <button className={button} type="button" disabled={busy || !state.replied || state.stage !== 'initial'}
            onClick={() => run('unchanged')}>Load unchanged statement</button>
          <button className={button} type="button" disabled={busy || state.stage !== 'unchanged'}
            onClick={() => run('corrected')}>Load corrected statement</button>
          <button className={button} type="button" disabled={busy} onClick={() => run('advance')}>Advance clock ten minutes</button>
        </div>
      </>}
    </aside>
  );
}
