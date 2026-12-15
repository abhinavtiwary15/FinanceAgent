import './shared/workspace.css';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './shared/api';
import { pageHash, parseRoute } from './shared/routes.mjs';
import { useAppData } from './shared/AppDataContext';
import { ErrorBoundary } from './shared/ErrorBoundary';
import AppShell from './shared/AppShell';
import DashboardOverview from './features/reconciliation/DashboardOverview';
import RiskAnalysis from './features/reconciliation/RiskAnalysis';
import InvoiceDetail from './features/cases/InvoiceDetail';
import ReconciliationLedger from './features/reconciliation/ReconciliationLedger';
import MismatchDetection from './features/reconciliation/MismatchDetection';
import VendorManagement from './features/vendors/VendorManagement';
import ReportsAnalytics from './features/reports/ReportsAnalytics';
import PurchaseRegisterUpload from './features/imports/PurchaseRegisterUpload';
import FirmCloseBoard from './features/close/FirmCloseBoard';
import ImportExceptions from './features/imports/ImportExceptions';
import AgentSandbox from './features/cases/AgentSandbox';

export default function App({ signOut }) {
  const { source, sourceError, session } = useAppData();
  const [sandbox, setSandbox] = useState(null);
  const [sandboxRevision, setSandboxRevision] = useState(0);
  const updateSandbox = useCallback((next, refresh) => {
    setSandbox(next);
    if (refresh) setSandboxRevision(value => value + 1);
  }, []);
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const currentPage = route.page;
  const selectedInvoice = useRef(null);
  const setSelectedInvoice = row => { selectedInvoice.current = row; };
  // Signals InvoiceDetail to auto-open a draft type when navigating from Mismatch page
  const [defaultDraftType, setDefaultDraftType] = useState(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState('');

  async function handleResetDemo() {
    if (resetBusy) return;
    setResetBusy(true);
    setResetError('');
    const result = await api.resetDemo();
    if (result.error) {
      setResetError(result.error);
      setResetBusy(false);
      return;
    }
    window.location.reload();
  }

  useEffect(() => {
    const sync = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', sync);
    if (!window.location.hash) window.history.replaceState(null, '', pageHash('dashboard'));
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  const handleNavChange = (pageId) => {
    window.location.hash = pageHash(pageId, selectedInvoice.current?.reconciliation_id || route.id);
    if (pageId !== 'invoice') setDefaultDraftType(null);
  };

  const renderPage = () => {
    switch (currentPage) {
      case 'dashboard':
        return <DashboardOverview setCurrentPage={handleNavChange} setSelectedInvoice={setSelectedInvoice} />;
      case 'close':
      case 'close-pack':
        return <FirmCloseBoard packsOnly={currentPage === 'close-pack'} />;
      case 'quarantine':
        return <ImportExceptions />;
      case 'risk':
        return <RiskAnalysis setCurrentPage={handleNavChange} setSelectedInvoice={setSelectedInvoice} />;
      case 'ledger':
        return <ReconciliationLedger key={route.ledgerVendor || 'ledger'} initialSearch={route.ledgerVendor} setCurrentPage={handleNavChange} setSelectedInvoice={setSelectedInvoice} />;
      case 'mismatch':
        return <MismatchDetection setCurrentPage={handleNavChange} setSelectedInvoice={setSelectedInvoice} setDefaultDraftType={setDefaultDraftType} />;
      case 'vendor':
        return <VendorManagement />;
      case 'invoice':
        return <InvoiceDetail reconciliationId={route.id} setCurrentPage={handleNavChange} defaultDraftType={defaultDraftType}
          onDraftTypeConsumed={() => setDefaultDraftType(null)} sandbox={sandbox} />;
      case 'reports':
        return <ReportsAnalytics />;
      case 'upload':
        return <PurchaseRegisterUpload key={route.intakeId || 'upload'} setCurrentPage={handleNavChange}
          intakeClient={route.intakeClient} intakeId={route.intakeId} />;
      default:
        return <DashboardOverview setCurrentPage={handleNavChange} setSelectedInvoice={setSelectedInvoice} />;
    }
  };

  return (
    <AppShell currentPage={currentPage} canOpenInvoice={Boolean(route.id || selectedInvoice.current?.reconciliation_id)}
      onNavigate={handleNavChange} signOut={signOut}>
      {session.mode === 'open' && (
        <div role="status" aria-label="Open demo banner" className="df-notice flex flex-wrap items-center justify-between gap-3" data-tone="warning">
          <span>{session.demo_banner || 'Public demo. Synthetic data only. Do not upload real client records.'}</span>
          {session.imports_enabled !== false && (
            <button type="button" className="df-button df-button-secondary" onClick={handleResetDemo} disabled={resetBusy}>
              {resetBusy ? 'Resetting…' : 'Reset demo'}
            </button>
          )}
        </div>
      )}
      {resetError && <p role="alert" className="df-notice" data-tone="error">{resetError}</p>}
      {session.agent_sandbox && <AgentSandbox state={sandbox} onState={updateSandbox} />}
      {source === 'demo' && (
        <p role="status" className="df-notice" data-tone="warning">
          <strong>DEMO DATA</strong> <span>Exports are disabled.</span>
        </p>
      )}
      {sourceError && (
        <p role="alert" className="df-notice" data-tone="error">
          <strong>Live data unavailable.</strong> {sourceError}
        </p>
      )}
      <ErrorBoundary key={(route.id || currentPage) + ':' + sandboxRevision}>
        {renderPage()}
      </ErrorBoundary>
    </AppShell>
  );
}
