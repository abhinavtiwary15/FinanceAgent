import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Menu, X } from 'lucide-react';
import { brand } from '../../shared/brand.mjs';
import { documentationPath, publicRoutes } from '../../shared/routes.mjs';
import BrandMark from '../../shared/BrandMark.jsx';
import ThemeButton from '../../shared/ThemeButton.jsx';
import './landing.css';
import './public-chrome.css';

const navigation = [...publicRoutes, { id: 'docs', label: 'Documentation', path: documentationPath() }];

const footerGroups = repositoryUrl => [
  { title: 'Product', links: [
    { label: 'Launch Workspace', href: '/sign-in' },
    { label: 'GST Reconciliation', href: documentationPath('gst-reconciliation') },
    { label: 'Reports & Close Packs', href: documentationPath('reports-close-packs') },
  ] },
  { title: 'Resources', links: [
    { label: 'Documentation Centre', href: documentationPath() },
    { label: 'Getting Started', href: '/guide' },
    { label: 'Synthetic Demo Guide', href: documentationPath('synthetic-demo') },
  ] },
  { title: 'About', links: [
    { label: 'Security & Limitations', href: documentationPath('security-limitations') },
    { label: 'System Architecture', href: documentationPath('system-architecture') },
    { label: 'GitHub Repository', href: repositoryUrl },
  ] },
];

function HomeLink({ current }) {
  return <a className="landing-wordmark" href="/" data-native-navigation aria-label={brand.name + ' home'}
    aria-current={current === 'home' ? 'page' : undefined}>
    <BrandMark shortName={brand.shortName} />
    <span>{brand.name}</span>
  </a>;
}

export function LaunchLink({ className = '' }) {
  return <a className={['landing-action', className].filter(Boolean).join(' ')} href="/sign-in">Launch Workspace</a>;
}

export function PublicUtilities() {
  return <div className="public-utilities">
    <a href="/"><ArrowLeft size={15} aria-hidden="true" /> Back to Website</a>
    <ThemeButton />
  </div>;
}

export function PublicNav({ current }) {
  const [open, setOpen] = useState(false);
  const header = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    const update = () => header.current?.toggleAttribute('data-scrolled', window.scrollY > 24);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  return <header ref={header} className="landing landing-header public-header" onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  }}>
    <div className="landing-wrap landing-nav">
      <HomeLink current={current} />
      <nav id="landing-navigation" aria-label="Public navigation" className="landing-nav-links" data-open={open}>
        {navigation.map(route => <a key={route.id} href={route.path} onClick={() => setOpen(false)}
          aria-current={current === route.id ? 'page' : undefined}>{route.label}</a>)}
      </nav>
      <LaunchLink className="landing-nav-launch" />
      <button type="button" ref={trigger} className="df-icon-button landing-menu"
        aria-controls="landing-navigation" aria-expanded={open} aria-label={open ? 'Close menu' : 'Open menu'}
        onClick={() => setOpen(value => !value)}>
        {open ? <X size={21} aria-hidden="true" /> : <Menu size={21} aria-hidden="true" />}
      </button>
    </div>
  </header>;
}

export function PublicFooter({ current, guide, repositoryUrl = brand.repositoryUrl }) {
  const path = guide ? documentationPath(guide)
    : current === 'docs' ? documentationPath() : publicRoutes.find(route => route.id === current)?.path;

  return <footer className="landing landing-footer public-footer">
    <div className="landing-wrap public-footer-grid">
      <div className="public-footer-brand">
        <HomeLink current={current} />
        <p>{brand.description}</p>
      </div>
      <nav aria-label="Footer navigation">
        {footerGroups(repositoryUrl).map(group => <div className="public-footer-group" key={group.title}>
          <h2>{group.title}</h2>
          <ul>{group.links.map(link => <li key={link.href}>
            <a href={link.href} aria-current={link.href === path ? 'page' : undefined}>{link.label}</a>
          </li>)}</ul>
        </div>)}
      </nav>
    </div>
    <div className="landing-wrap public-footer-credit">
      <p>
        FinAgent. Prototype on synthetic data.{' '}
        <a href={repositoryUrl + '/blob/main/LICENSE'}>License</a>
        {' · '}
        <a href={repositoryUrl + '#contributors'}>Contributors</a>
      </p>
    </div>
  </footer>;
}
