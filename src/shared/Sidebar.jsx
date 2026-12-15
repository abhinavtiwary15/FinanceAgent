import { useState } from 'react';
import { ArrowLeft, BookOpen, ChevronRight, ClipboardList, Files, Landmark, Building2 } from 'lucide-react';
import { documentationPath, workspaceRoutes } from './routes.mjs';

const groups = [
  { id: 'firm', label: 'Firm overview', Icon: ClipboardList },
  { id: 'review', label: 'Reconciliation', Icon: Landmark },
  { id: 'vendors', label: 'Vendors & evidence', Icon: Building2 },
  { id: 'imports', label: 'Imports & reporting', Icon: Files },
];

export function workspacePageTitle(page) {
  return workspaceRoutes.find(route => route.id === page)?.label || 'Workspace';
}

function Navigation({ currentPage, canOpenInvoice, onNavigate, drawer = false }) {
  const [focused, setFocused] = useState(null);
  const prefix = drawer ? 'drawer' : 'desktop';

  function restoreGroup(event) {
    if (event.key !== 'Escape' || drawer) return;
    const trigger = event.target.closest('section')?.querySelector('.df-dock-button');
    if (trigger) {
      setFocused(null);
      trigger.focus();
    }
  }

  return <nav className="df-sidebar" aria-label="Workspace" onKeyDown={restoreGroup}>
    <div id={drawer ? undefined : 'workspace-category'}>
      {groups.map(({ id, label, Icon }) => {
        const expanded = !focused || focused === id;
        return <section key={id}>
          <button className="df-dock-button" type="button" aria-label={label}
            aria-expanded={expanded} aria-controls={prefix + id}
            data-current={workspaceRoutes.some(route => route.id === currentPage && route.group === id)}
            onClick={event => {
              setFocused(focused === id ? null : id);
              if (!event.detail) requestAnimationFrame(() =>
                document.getElementById(prefix + id)?.querySelector('button:enabled')?.focus());
            }}>
            <Icon size={16} aria-hidden="true" />{label}<ChevronRight size={14} aria-hidden="true" />
          </button>
          <ul id={prefix + id} hidden={!expanded}>
            {workspaceRoutes.filter(route => route.group === id).map(route => {
              const disabled = route.id === 'invoice' && !canOpenInvoice;
              return <li key={route.id}><button type="button" className="df-nav-item" disabled={disabled}
                title={disabled ? 'Open an invoice from the ledger first' : undefined}
                aria-current={currentPage === route.id ? 'page' : undefined}
                onClick={() => { setFocused(null); onNavigate(route.id); }}>
                {route.label}
              </button></li>;
            })}
          </ul>
        </section>;
      })}
    </div>
    <div className="df-drawer-links">
      <a className="df-dock-button" href={documentationPath()} aria-label="Help & Documentation">
        <BookOpen size={16} aria-hidden="true" />Help & Documentation
      </a>
      <a className="df-dock-button" href="/" aria-label="Back to Website">
        <ArrowLeft size={16} aria-hidden="true" />Back to Website
      </a>
    </div>
  </nav>;
}

export function WorkspaceDrawerLinks(props) {
  return <Navigation {...props} drawer />;
}

export default Navigation;
