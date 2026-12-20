import { useEffect, useState } from 'react';
import {
  BookOpen, Check, ClipboardCheck, FileCheck2, FileText, GitCompareArrows, Landmark, ScanSearch, ShieldCheck,
} from 'lucide-react';
import { brand } from '../../shared/brand.mjs';
import { documentationPath, publicRoutes } from '../../shared/routes.mjs';
import { LaunchLink, PublicFooter, PublicNav, PublicUtilities } from './PublicChrome.jsx';
import './public-pages.css';

const screens = [
  {
    id: 'ledger', title: 'Reconciliation Ledger', file: 'product-ledger.webp',
    alt: 'FinAgent ledger with scoped GST exceptions, ITC amounts and invoice audit actions',
    description: 'Filter by client, source or exception type, then open the invoice behind a row to compare the register and statement evidence.',
  },
  {
    id: 'invoice', title: 'Invoice Case', file: 'product-invoice.webp',
    alt: 'FinAgent invoice case displaying synthetic discrepancy evidence and investigation controls',
    description: 'Inspect the original source rows and case events before reviewing an investigation or approving a proposed action.',
  },
  {
    id: 'close-board', title: 'Firm Close Board', file: 'product-close-board.webp',
    alt: 'FinAgent close board listing synthetic client periods and outstanding reconciliation work',
    description: 'Review period coverage, assignments and remaining cases before inspecting the snapshot used for sign-off.',
  },
];

function PublicPageHeading({ label, title, accent, description, children }) {
  return <div className="public-page-heading">
    <p className="landing-kicker">{label}</p>
    <h1>{title} <em>{accent}</em></h1>
    <p>{description}</p>
    {children}
  </div>;
}

function WorkspaceScreen({ screen, eager = false }) {
  return <figure className="public-screenshot">
    <img src={'/landing/' + screen.file} alt={screen.alt} width="1280" height="860" loading={eager ? 'eager' : 'lazy'} />
    <figcaption>{screen.title} <span>Synthetic workspace</span></figcaption>
  </figure>;
}

function WorkflowPage() {
  return <>
    <section className="landing-wrap public-page-hero public-split">
      <PublicPageHeading label="Workflow" title="From source files" accent="to a signed close."
        description="Reconcile the purchase register against GSTR-2B for one client and filing period. Resolve exceptions with evidence, then review the period’s close pack." />
      <figure className="public-flow" aria-labelledby="workflow-diagram-caption">
        <div className="public-flow-pair">
          <div><FileText aria-hidden="true" /><strong>Purchase Register</strong><span>Invoices and claimed ITC</span></div>
          <div><Landmark aria-hidden="true" /><strong>GSTR-2B</strong><span>Supplier-reported statement</span></div>
        </div>
        <div className="public-flow-join" aria-hidden="true" />
        <div className="public-flow-match"><GitCompareArrows aria-hidden="true" /><div><strong>Compare source rows</strong><span>Same client and filing period</span></div></div>
        <div className="public-flow-join public-flow-split" aria-hidden="true" />
        <div className="public-flow-pair public-flow-results">
          <div><Check aria-hidden="true" /><strong>Matched records</strong></div>
          <div><ScanSearch aria-hidden="true" /><strong>Exceptions to review</strong></div>
        </div>
        <figcaption id="workflow-diagram-caption">Both source files feed the reconciliation. Exceptions go to invoice review.</figcaption>
      </figure>
    </section>
    <section className="public-band">
      <div className="landing-wrap public-split public-page-section">
        <div className="public-section-copy">
          <h2>Review the period before signing.</h2>
          <ol className="public-checklist">
            <li><strong>Confirm source coverage.</strong> Check that the intended purchase register and statement are available for the period.</li>
            <li><strong>Review exceptions.</strong> Check missing entries, amount differences and source quality against the original records.</li>
            <li><strong>Review and sign.</strong> Inspect the close-pack snapshot and record any required carry-forward disposition before CA sign-off.</li>
          </ol>
          <a className="landing-text-link" href={documentationPath('reports-close-packs')}>Read the close-pack documentation</a>
        </div>
        <WorkspaceScreen screen={screens[2]} />
      </div>
    </section>
  </>;
}

function ProductPage() {
  const [screen, setScreen] = useState(screens[0]);
  return <>
    <section className="landing-wrap public-page-hero public-product-hero">
      <PublicPageHeading label="Product" title="One workspace for" accent="GST reconciliation."
        description="Trace input tax credit exposure to source rows, investigate the invoice and see which work still needs approval before close." />
      <div className="public-product-review">
        <div className="public-screen-picker" role="group" aria-label="Choose a workspace screen">
          {screens.map(item => <button type="button" key={item.id} aria-pressed={item === screen}
            aria-controls="public-workspace-screen" onClick={() => setScreen(item)}>{item.title}</button>)}
        </div>
        <div id="public-workspace-screen" aria-live="polite">
          <WorkspaceScreen screen={screen} eager />
          <p>{screen.description}</p>
        </div>
      </div>
    </section>
    <section className="public-band">
      <div className="landing-wrap public-page-section">
        <h2>Follow a finding from summary to evidence.</h2>
        <dl className="public-feature-list">
          <div><dt>Scope and exposure</dt><dd>Use Dashboard Overview and Risk Analysis to see material exceptions within a selected scope.</dd></div>
          <div><dt>Source and evidence</dt><dd>Review specific mismatches, see the origin of amounts and trace supplier patterns in Vendor Management.</dd></div>
          <div><dt>Reporting and close</dt><dd>Export the active financial scope where supported, or inspect a signed close-pack version as a working paper.</dd></div>
        </dl>
        <LaunchLink />
      </div>
    </section>
  </>;
}

const investigation = [
  {
    id: 'evidence', Icon: ScanSearch, title: 'Inspect source evidence',
    description: 'The investigation checks period coverage and inspects the scoped invoice and its case context.',
    record: 'Tool name, result, evidence version and provenance',
  },
  {
    id: 'proposal', Icon: FileText, title: 'Propose a next action',
    description: 'The case can call for internal review, a corrected source or supplier outreach. The proposal is advisory.',
    record: 'Proposed action and supporting findings',
  },
  {
    id: 'approval', Icon: ShieldCheck, title: 'Obtain CA approval',
    description: 'A CA reviews the exact outreach and reminder before they can be queued. The synthetic demo uses a simulated mailbox.',
    record: 'Approved content and case events',
  },
  {
    id: 'sign-off', Icon: FileCheck2, title: 'Sign off the evidence',
    description: 'Once the latest source evidence supports resolution, the CA signs the version they reviewed. A source change can require another review.',
    record: 'Reviewed evidence version and sign-off',
  },
];

function AgentsPage() {
  const [phase, setPhase] = useState(investigation[0]);
  return <>
    <section className="landing-wrap public-page-hero public-split">
      <PublicPageHeading label="Agents" title="An evidence trail." accent="A human decision."
        description="The agent reads scoped records, records what it checked and proposes a next action. A CA owns approval and sign-off." />
      <div className="public-investigation">
        <ol aria-label="Investigation and approval sequence">
          {investigation.map(({ id, Icon, title }, index) => <li key={id}>
            <button type="button" aria-pressed={phase.id === id} aria-controls="public-evidence"
              onClick={() => setPhase(investigation[index])}><Icon size={18} aria-hidden="true" />{title}</button>
          </li>)}
        </ol>
        <div id="public-evidence" aria-live="polite">
          <h2>{phase.title}</h2>
          <p>{phase.description}</p>
          <dl><dt>Case records</dt><dd>{phase.record}</dd></dl>
        </div>
      </div>
    </section>
    <section className="public-band">
      <div className="landing-wrap public-split public-page-section">
        <WorkspaceScreen screen={screens[1]} />
        <div className="public-section-copy">
          <h2>Read the trace inside the invoice case.</h2>
          <p>The case labels where findings came from. Gemini marks steps it actually produced. Rules, scripted and local-model steps carry separate labels.</p>
          <p>Use the case timeline to review changes in evidence, approval, outreach and sign-off.</p>
          <a className="landing-text-link" href={documentationPath('agent-investigation')}>Read the investigation documentation</a>
        </div>
      </div>
    </section>
  </>;
}

const guideSteps = [
  { Icon: Landmark, title: 'Open a seeded period', description: 'Launch the workspace and use the Firm Close Board to find a period and its outstanding cases.' },
  { Icon: ScanSearch, title: 'Follow an exception', description: 'Open an invoice case and compare the purchase-register evidence, statement coverage and investigation trace.' },
  { Icon: ClipboardCheck, title: 'Review approval and close', description: 'Follow the case through CA review, then inspect the close-pack snapshot and any recorded sign-off.' },
];

function GuidePage() {
  return <>
    <section className="landing-wrap public-page-hero public-split">
      <PublicPageHeading label="Guide" title="Your first" accent="reconciliation review."
        description="Use a seeded case to learn where to find the financial records, the agent’s findings and the CA’s decision.">
        <LaunchLink />
      </PublicPageHeading>
      <ol className="public-guide-steps" aria-label="First review checklist">
        {guideSteps.map(({ Icon, title, description }) => <li key={title}>
          <Icon size={24} aria-hidden="true" /><div><h2>{title}</h2><p>{description}</p></div>
        </li>)}
      </ol>
    </section>
    <section className="public-band">
      <div className="landing-wrap public-page-section public-guide-resources">
        <div className="public-section-copy">
          <h2>Before you launch.</h2>
          <p>Use only synthetic data in the public demo. The demo simulates supplier messages. Use a firm-authorized environment for real client records.</p>
          <a className="landing-text-link" href={documentationPath('security-limitations')}>Read security and limitations</a>
        </div>
        <div className="public-faq">
          <details>
            <summary>Why am I asked for a token?</summary>
            <p>A synthetic server normally opens without a token. A sign-in screen can also appear when the session check is unavailable. Ask your firm which sign-in method applies.</p>
          </details>
          <details>
            <summary>Where is the complete local walkthrough?</summary>
            <p>Use the <a href={documentationPath('synthetic-demo')}>Synthetic Demo Guide</a> for the official launcher and simulated supplier reply through signed close pack.</p>
          </details>
          <a className="landing-text-link" href={documentationPath()}><BookOpen size={16} aria-hidden="true" /> Browse all documentation</a>
        </div>
      </div>
    </section>
  </>;
}

const pages = { workflow: WorkflowPage, product: ProductPage, agents: AgentsPage, guide: GuidePage };

export default function PublicPages({ page }) {
  const Page = pages[page];

  useEffect(() => {
    document.title = publicRoutes.find(route => route.id === page).label + ' | ' + brand.name;
    return () => { document.title = brand.browserTitle; };
  }, [page]);

  return <div className="landing public-page public-surface">
    <a className="df-skip-link" href="#public-main">Skip to content</a>
    <PublicNav current={page} />
    <PublicUtilities />
    <main id="public-main" tabIndex={-1}><Page /></main>
    <PublicFooter current={page} />
  </div>;
}
