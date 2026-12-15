import { BookOpen, LogOut, Menu, Search, Settings } from 'lucide-react';
import { brand } from './brand.mjs';
import { documentationPath, pageHash, workspaceRoutes } from './routes.mjs';
import BrandMark from './BrandMark.jsx';
import ThemeButton from './ThemeButton.jsx';

export default function AppTopNav({ toolbarRef, currentPage, pageTitle, profile, source, sourceError, drawerOpen, onOpenDrawer, onOpenSettings, onSignOut, menuTrigger, commandTrigger, onOpenCommands }) {
  const sourceLabel = sourceError ? 'Data unavailable' : source === 'demo' ? 'Demo data' : '';
  const guide = workspaceRoutes.find(route => route.id === currentPage)?.guide;
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';

  return (
    <header ref={toolbarRef} className="df-topbar" aria-label="Workspace toolbar">
      <div className="df-topbar-inner">
        <div className="df-topbar-controls">
          <a className="df-brand" href={pageHash('dashboard')} aria-label={brand.name + ' dashboard'} onClick={event => {
            event.preventDefault();
            window.location.hash = pageHash('dashboard');
            window.location.reload();
          }}>
            <BrandMark shortName={brand.shortName} />
            <span>{brand.name}</span>
          </a>
          <div className="df-topbar-actions">
            <button type="button" ref={commandTrigger} className="df-icon-button df-command-trigger"
              aria-label="Open command palette" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" title={'Search commands · ' + shortcut} onClick={onOpenCommands}>
              <Search size={18} aria-hidden="true" /><span>Search</span><kbd>{shortcut}</kbd>
            </button>
            {guide && <a className="df-icon-button df-toolbar-help" href={documentationPath(guide)} aria-label={'Help for ' + pageTitle} title={'Help for ' + pageTitle}>
              <BookOpen size={18} aria-hidden="true" />
            </a>}
            <ThemeButton />
            <button type="button" className="df-icon-button" title="Settings" aria-label="Settings" onClick={onOpenSettings}>
              <Settings size={19} aria-hidden="true" />
            </button>
            {onSignOut && (
              <button type="button" className="df-icon-button" title="Sign out" aria-label="Sign out" onClick={onSignOut}>
                <LogOut size={19} aria-hidden="true" />
              </button>
            )}
            <button type="button" ref={menuTrigger} className="df-icon-button df-mobile-trigger"
              aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={drawerOpen}
              aria-controls="workspace-navigation" onClick={onOpenDrawer}>
              <Menu size={21} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="df-topbar-details">
          <div className="df-topbar-context">
            <span className="df-current-page">{pageTitle}</span>
            {sourceLabel && <span className="df-status" data-tone={sourceError ? 'error' : 'warning'}>{sourceLabel}</span>}
          </div>
          <div className="df-preparer">
            <span className="df-caption">Preparer</span>
            <span className="df-preparer-name" title={profile?.name || 'No preparer set'}>{profile?.name || 'No preparer set'}</span>
          </div>
        </div>
      </div>
    </header>
  );
}
