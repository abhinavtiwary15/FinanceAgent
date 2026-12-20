import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Copy, Search, X } from 'lucide-react';
import { brand } from '../../shared/brand.mjs';
import { documentationPath } from '../../shared/routes.mjs';
import { PublicFooter, PublicNav, PublicUtilities } from '../landing/PublicChrome.jsx';
import { guides, searchGuides } from './guides.mjs';
import './documentation.css';

function DocumentationSearch() {
  const [query, setQuery] = useState('');
  const search = query.trim();
  const results = searchGuides(search);
  return <search className="docs-search">
    <label className="df-field-label" htmlFor="docs-search">Search documentation</label>
    <div className="docs-search-field">
      <Search size={18} aria-hidden="true" />
      <input id="docs-search" type="search" value={query} placeholder="Try evidence provenance or demo reset"
        onChange={event => setQuery(event.target.value)} />
      {query && <button type="button" aria-label="Clear documentation search" className="df-icon-button" onClick={() => {
        setQuery('');
        document.getElementById('docs-search')?.focus();
      }}><X size={17} aria-hidden="true" /></button>}
    </div>
    {search && <div className="docs-search-results">
      <p role="status">{results.length ? results.length + (results.length === 1 ? ' guide found' : ' guides found') : 'No guides match your search.'}</p>
      <ul>{results.map(({ guide, section }) => <li key={guide.id}>
        <a href={documentationPath(guide.id) + (section ? '#' + section.id : '')} onClick={() => setQuery('')}>
          <span><strong>{guide.title}</strong>{section && <small>{section.title}</small>}</span><ArrowRight size={16} aria-hidden="true" />
        </a>
      </li>)}</ul>
    </div>}
  </search>;
}

function CodeBlock({ label, value }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('Copied');
    } catch {
      setStatus('Copy unavailable. Select the text to copy it.');
    }
  }

  return <div className="docs-code">
    <div><p>{label}</p><button type="button" aria-label={'Copy ' + label} onClick={copy}><Copy size={15} aria-hidden="true" /> Copy</button></div>
    <pre><code>{value}</code></pre>
    {status && <p className="docs-copy-status" role="status">{status}</p>}
  </div>;
}

function GuideSections({ guide, complete }) {
  return <div className="docs-guide-sections">
    {guide.sections.map(section => <section key={section.id} id={complete ? guide.id + '-' + section.id : section.id} className="docs-section" tabIndex={-1}>
      {complete ? <h3>{section.title}</h3> : <h2>{section.title}</h2>}
      {section.paragraphs?.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
      {section.steps && <ol>{section.steps.map(step => <li key={step}>{step}</li>)}</ol>}
      {section.code?.map(block => <CodeBlock key={block.label} {...block} />)}
    </section>)}
  </div>;
}

function DocsHome() {
  return <div className="docs-home">
    <header className="docs-hero">
      <h1>Documentation <em>Centre.</em></h1>
      <p>Guides for reconciling GST records, reviewing evidence, running the synthetic demo and setting up a FinAgent workspace.</p>
      <DocumentationSearch />
    </header>
    <a className="docs-complete" href={documentationPath('complete')}>
      <BookOpen size={23} aria-hidden="true" />
      <span><strong>Complete Documentation</strong><small>Read all ten guides with one table of contents.</small></span>
      <ArrowUpRight size={21} aria-hidden="true" />
    </a>
    <nav className="docs-catalogue" aria-label="Documentation guides">
      {guides.map(guide => <a href={documentationPath(guide.id)} key={guide.id}>
        <span><strong>{guide.title}</strong><small>{guide.description}</small></span>
        <ArrowUpRight size={17} aria-hidden="true" />
      </a>)}
    </nav>
  </div>;
}

function GuideNavigation({ current }) {
  return <details className="docs-guide-menu">
    <summary>Browse guides</summary>
    <nav aria-label="Browse guides">
      <a className="docs-text-link" href={documentationPath('complete')} aria-current={current === 'complete' ? 'page' : undefined}>Complete Documentation</a>
      {guides.map(guide => <a key={guide.id} href={documentationPath(guide.id)}
        aria-current={current === guide.id ? 'page' : undefined}>{guide.title}</a>)}
    </nav>
  </details>;
}

function GuideView({ current, guide, complete }) {
  const shown = complete ? guides : [guide];
  const index = guides.indexOf(guide);
  return <div className="docs-reading-layout">
    <aside className="docs-reading-sidebar">
      <DocumentationSearch />
      <GuideNavigation current={current} />
      <nav className="docs-toc" aria-label="Table of contents">
        <p>On this page</p>
        <ul>{complete ? shown.map(item => <li key={item.id}><a href={'#' + item.id}>{item.title}</a></li>)
          : guide.sections.map(section => <li key={section.id}><a href={'#' + section.id}>{section.title}</a></li>)}</ul>
      </nav>
    </aside>
    <article className="docs-reading">
      <a className="docs-text-link" href={documentationPath()}><ArrowLeft size={16} aria-hidden="true" /> All guides</a>
      <header><h1>{complete ? 'Complete Documentation' : guide.title}</h1>
        <p>{complete ? 'All ten FinAgent guides in a single reference.' : guide.description}</p></header>
      {shown.map(item => complete ? <section className="docs-full-guide" key={item.id} id={item.id} tabIndex={-1}>
        <h2>{item.title}</h2>
        <GuideSections guide={item} complete />
      </section> : <GuideSections key={item.id} guide={item} />)}
      {!complete && <nav className="docs-adjacent" aria-label="Adjacent guides">
        {guides[index - 1] && <a href={documentationPath(guides[index - 1].id)}><ArrowLeft size={16} aria-hidden="true" /> {guides[index - 1].title}</a>}
        {guides[index + 1] && <a className="docs-adjacent-next" href={documentationPath(guides[index + 1].id)}>{guides[index + 1].title} <ArrowRight size={16} aria-hidden="true" /></a>}
      </nav>}
    </article>
  </div>;
}

export default function Documentation({ current, hash }) {
  const complete = current === 'complete';
  const guide = guides.find(item => item.id === current);

  useEffect(() => {
    document.title = (complete ? 'Complete Documentation' : guide?.title || 'Documentation Centre') + ' | ' + brand.name;
    return () => { document.title = brand.browserTitle; };
  }, [complete, guide]);

  useEffect(() => {
    if (!hash) return;
    const element = document.getElementById(hash.slice(1));
    if (element) {
      element.scrollIntoView({ behavior: 'instant' });
      element.focus({ preventScroll: true });
    }
  }, [current, hash]);

  return <div className="df-docs public-surface">
    <a className="df-skip-link" href="#documentation-content">Skip to documentation</a>
    <PublicNav current="docs" />
    <PublicUtilities />
    <main id="documentation-content" tabIndex={-1}>
      {!current ? <DocsHome /> : complete || guide ? <GuideView current={current} guide={guide} complete={complete} />
        : <section className="docs-home"><h1>Guide unavailable</h1><p>Choose a guide from the Documentation Centre.</p>
          <a className="docs-text-link" href={documentationPath()}>All guides <ArrowRight size={16} aria-hidden="true" /></a></section>}
    </main>
    <PublicFooter current="docs" guide={current} />
  </div>;
}
