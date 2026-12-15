import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, BookOpen, CornerDownLeft, Globe, Moon, Search, Settings, Sun, X } from 'lucide-react';
import { documentationPath, workspaceRoutes } from './routes.mjs';
import { searchGuides } from '../features/docs/guides.mjs';

export default function CommandPalette({ canOpenInvoice, onNavigate, theme, onToggleTheme, onSettings, onClose, restoreFocus }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState(0);
  const filter = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = value => filter.every(word => value.toLowerCase().includes(word));
  const destinations = workspaceRoutes.filter(route => (route.id !== 'invoice' || canOpenInvoice) && matches(route.label))
    .map(({ id, label }) => ({ id, label, action: () => onNavigate(id), type: 'Workspace' }));
  const actions = [
    { id: 'settings', label: 'Open Settings', Icon: Settings, action: onSettings },
    { id: 'theme', label: theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', Icon: theme === 'dark' ? Sun : Moon, action: onToggleTheme },
    { id: 'website', label: 'Back to Website', Icon: Globe, href: '/' },
    { id: 'documentation', label: 'Help & Documentation', Icon: BookOpen, href: documentationPath() },
    { id: 'complete-documentation', label: 'Complete Documentation', Icon: BookOpen, href: documentationPath('complete') },
  ].filter(option => matches(option.label + (option.id === 'theme' ? ' appearance mode' : option.id === 'complete-documentation' ? ' all guides reference' : ''))).map(option => ({ ...option, type: 'Action' }));
  const guides = filter.length ? searchGuides(query).slice(0, 6).map(({ guide, section }) => ({
    id: 'guide-' + guide.id, label: guide.title, detail: section?.title, Icon: BookOpen,
    href: documentationPath(guide.id) + (section ? '#' + section.id : ''), type: 'Guide',
  })) : [];
  const items = [...destinations, ...actions, ...guides];
  const active = Math.min(selection, items.length - 1);

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    input.current.focus();
    return () => { if (element.open) element.close(); };
  }, []);

  useEffect(() => {
    if (active >= 0) document.getElementById('command-option-' + active)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function choose(item) {
    if (!item) return;
    if (item.href) {
      window.location.assign(item.href);
      return;
    }
    if (item.id === 'settings') restoreFocus?.();
    onClose(item.id !== 'settings');
    item.action();
  }

  function onKeyDown(event) {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (!items.length) return;
        event.preventDefault();
        setSelection((active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
        break;
      case 'Home':
        if (!items.length) return;
        event.preventDefault();
        setSelection(0);
        break;
      case 'End':
        if (!items.length) return;
        event.preventDefault();
        setSelection(items.length - 1);
        break;
      case 'Enter':
        if (event.target !== input.current || event.nativeEvent.isComposing) return;
        event.preventDefault();
        choose(items[active]);
        break;
      case 'Tab':
        event.preventDefault();
        if (event.target === input.current) dialog.current.querySelector('button').focus();
        else input.current.focus();
        break;
      default: break;
    }
  }

  return <dialog className="df-command" ref={dialog} aria-labelledby="command-title" onKeyDown={onKeyDown}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2 id="command-title">Command palette</h2>
      <button className="df-icon-button" type="button" aria-label="Close command palette" onClick={() => onClose()}><X size={19} aria-hidden="true" /></button>
    </header>
    <div className="df-command-input">
      <Search size={19} aria-hidden="true" />
      <input ref={input} type="text" role="combobox" aria-label="Search destinations and documentation" autoComplete="off"
        aria-autocomplete="list" aria-expanded="true" aria-controls="command-results"
        aria-activedescendant={active >= 0 ? 'command-option-' + active : undefined}
        placeholder="Search pages, guides and settings" value={query}
        onChange={event => { setQuery(event.target.value); setSelection(0); }} />
    </div>
    {!items.length && <p role="status" className="df-command-empty">No matching destinations or guides.</p>}
    <ul id="command-results" role="listbox" aria-label="Commands">
      {items.map((item, index) => <li key={item.id} id={'command-option-' + index} role="option" aria-selected={active === index}
        onMouseMove={() => setSelection(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
        {item.Icon && <item.Icon size={16} aria-hidden="true" />}
        <span>{item.label}{item.detail && <small>{item.detail}</small>}</span>
        <small className="df-command-type">{item.type}</small>
      </li>)}
    </ul>
    <footer>
      <span><kbd><ArrowUp size={12} aria-label="Up" /></kbd><kbd><ArrowDown size={12} aria-label="Down" /></kbd> Select</span>
      <span><kbd><CornerDownLeft size={12} aria-label="Enter" /></kbd> Open</span>
      <span><kbd>Esc</kbd> Close</span>
    </footer>
  </dialog>;
}
