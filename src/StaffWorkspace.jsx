import { useEffect } from 'react';
import App from './App.jsx';
import { AppDataProvider } from './shared/AppDataContext.jsx';
import SessionGate from './SessionGate.jsx';

export default function StaffWorkspace() {
  useEffect(() => {
    // A restored document can contain staff UI from before sign-out in this tab.
    function revalidateRestoredPage(event) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener('pageshow', revalidateRestoredPage);
    return () => window.removeEventListener('pageshow', revalidateRestoredPage);
  }, []);

  return <SessionGate>
    {(session, signOut) => (
      <AppDataProvider key={session.tenant} session={session}>
        <App signOut={signOut} />
      </AppDataProvider>
    )}
  </SessionGate>;
}
