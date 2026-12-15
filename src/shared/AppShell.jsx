import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useAppData } from './AppDataContext';
import AppTopNav from './AppTopNav';
import Sidebar, { WorkspaceDrawerLinks, workspacePageTitle } from './Sidebar';
import SettingsPanel from './SettingsPanel';
import CommandPalette from './CommandPalette';
import { useTheme } from './theme';
import './shell.css';

export default function AppShell({ currentPage, canOpenInvoice, onNavigate, signOut, children }) {
  const { source, sourceError, profile, session } = useAppData();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const shell = useRef(null);
  const toolbar = useRef(null);
  const drawer = useRef(null);
  const menuTrigger = useRef(null);
  const desktopNavigation = useRef(null);
  const commandTrigger = useRef(null);
  const commandInvoker = useRef(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [theme, toggleTheme] = useTheme();

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      shell.current?.style.setProperty('--df-toolbar-height', entry.borderBoxSize[0].blockSize + 'px');
    });
    observer.observe(toolbar.current, { box: 'border-box' });
    return () => observer.disconnect();
  }, []);

  const openCommands = useCallback(() => {
    if (document.querySelector('dialog[open]')) return;
    commandInvoker.current = document.activeElement;
    setCommandOpen(true);
  }, []);

  useEffect(() => {
    function onShortcut(event) {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat) openCommands();
    }
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [openCommands]);

  function restoreCommandFocus() {
    const invoker = commandInvoker.current;
    const target = invoker instanceof HTMLElement && invoker !== document.body && invoker.getClientRects().length
      ? invoker : commandTrigger.current;
    target?.focus({ preventScroll: true });
  }

  function closeCommands(restore = true) {
    setCommandOpen(false);
    if (restore) requestAnimationFrame(restoreCommandFocus);
  }

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)');
    function closeOnDesktop() {
      if (desktop.matches && drawer.current?.open) drawer.current.close();
    }
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);

  useEffect(() => {
    if (drawer.current?.open) drawer.current.close();
  }, [currentPage]);

  useEffect(() => {
    if (!drawerOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [drawerOpen]);

  function openDrawer() {
    drawer.current.showModal();
    setDrawerOpen(true);
  }

  function onDrawerClose() {
    setDrawerOpen(false);
    if (menuTrigger.current?.getClientRects().length) {
      menuTrigger.current.focus();
    } else {
      desktopNavigation.current?.querySelector('.df-dock-button[data-current="true"]')?.focus();
    }
  }

  const sidebar = { currentPage, canOpenInvoice, onNavigate };

  return (
    <div className="df-shell" ref={shell}>
      <a className="df-skip-link" href="#workspace-content" onClick={event => {
        event.preventDefault();
        document.getElementById('workspace-content')?.focus();
      }}>Skip to content</a>
      <AppTopNav toolbarRef={toolbar} currentPage={currentPage} pageTitle={workspacePageTitle(currentPage)} source={source} sourceError={sourceError} profile={profile}
        drawerOpen={drawerOpen} menuTrigger={menuTrigger} onOpenDrawer={openDrawer}
        commandTrigger={commandTrigger} onOpenCommands={openCommands}
        onOpenSettings={() => setSettingsOpen(true)} onSignOut={session.mode === 'open' ? undefined : signOut} />
      <div className="df-shell-layout">
        <aside className="df-desktop-rail" ref={desktopNavigation}>
          <Sidebar {...sidebar} />
        </aside>
        <main id="workspace-content" className="df-workspace-content" tabIndex={-1}>
          {children}
        </main>
      </div>
      <dialog id="workspace-navigation" className="df-drawer" ref={drawer}
        aria-labelledby="workspace-navigation-title" onClose={onDrawerClose}>
        <div className="df-drawer-header">
          <h2 id="workspace-navigation-title" className="df-section-heading">Workspace navigation</h2>
          <button type="button" className="df-icon-button" autoFocus aria-label="Close navigation" onClick={() => drawer.current.close()}>
            <X size={22} aria-hidden="true" />
          </button>
        </div>
        <WorkspaceDrawerLinks {...sidebar} onNavigate={page => {
          drawer.current.close();
          onNavigate(page);
        }} />
      </dialog>
      {commandOpen && <CommandPalette canOpenInvoice={canOpenInvoice} onNavigate={onNavigate} theme={theme}
        onToggleTheme={toggleTheme} onClose={closeCommands} restoreFocus={() => {
          document.querySelector('.df-command[open]')?.close();
          restoreCommandFocus();
        }} onSettings={() => setSettingsOpen(true)} />}
      {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
