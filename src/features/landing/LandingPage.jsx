import { useEffect, useLayoutEffect, useRef } from 'react';
import { ArrowRight, FileCheck2, GitCompareArrows, Layers3, ScanSearch } from 'lucide-react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { brand } from '../../shared/brand.mjs';
import ChampagneTrail from './ChampagneTrail.jsx';
import LedgerVisual from './LedgerVisual.jsx';
import { LaunchLink, PublicFooter, PublicNav } from './PublicChrome.jsx';
import './landing.css';

const chapters = [
  { title: 'Sources', Icon: Layers3, line: 'Start with two records.', text: 'The Purchase Register and GSTR-2B provide independent records of the same period.' },
  { title: 'Alignment', Icon: GitCompareArrows, line: 'Match invoice by invoice.', text: 'For INV-102, the register shows ₹21,240 and GSTR-2B shows ₹20,640. The ₹600 difference needs review.' },
  { title: 'Evidence', Icon: ScanSearch, line: 'Explain the difference.', text: 'The case brings the source rows together. In this illustration, a corrected statement confirms the amount in the firm’s register.' },
  { title: 'Approval', Icon: FileCheck2, line: 'Close with a verified record.', text: 'A CA approves the resolution after reviewing the evidence. The verified entries and the approval record stay together.' },
];
const retiredFragments = new Set(['#workflow', '#product', '#capabilities', '#guide']);
const ledgerPoses = [0, .1, .34, .66, 1];

function Filament({ main }) {
  const svg = useRef(null);
  const track = useRef(null);
  const progress = useRef(null);
  const branches = useRef(null);

  useEffect(() => {
    const page = main.current;
    const update = () => {
      const bounds = page.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const points = [...page.querySelectorAll('[data-filament]')].map(element => {
        const box = element.getBoundingClientRect();
        return [Math.round(box.x - bounds.x), Math.round(box.y - bounds.y)];
      });
      const curve = points.reduce((path, [x, y], index) => {
        if (index === 0) return 'M ' + x + ' ' + y;
        const [previousX, previousY] = points[index - 1];
        const bend = (y - previousY) * .50;
        return path + ' C ' + previousX + ' ' + (previousY + bend) + ' ' + x + ' ' + (y - bend) + ' ' + x + ' ' + y;
      }, '');
      svg.current.setAttribute('viewBox', '0 0 ' + bounds.width + ' ' + bounds.height);
      track.current.setAttribute('d', curve);
      progress.current.setAttribute('d', curve);
      branches.current.setAttribute('d', [2, 4, 6].map(index => {
        const [x, y] = points[index];
        const end = x + Math.min(96, bounds.width * .13);
        return 'M ' + x + ' ' + y + ' Q ' + x + ' ' + (y + 26) + ' ' + end + ' ' + (y + 54);
      }).join(' '));
    };
    const observer = new ResizeObserver(update);
    observer.observe(page);
    update();
    return () => observer.disconnect();
  }, [main]);

  return <svg className="landing-filament" ref={svg} aria-hidden="true">
    <path ref={track} className="landing-filament-track" />
    <path ref={branches} className="landing-filament-branches" />
    <path ref={progress} className="landing-filament-live" pathLength="1" />
  </svg>;
}

function Story({ story, motion }) {
  return (
    <div className="landing-wrap landing-story" ref={story} data-phase="0">
      <div className="landing-story-copy">
        <section className="landing-hero" aria-labelledby="hero-title">
          <i className="landing-anchor landing-anchor-hero" data-filament aria-hidden="true" />
          <p className="landing-kicker"><span /> {brand.category}</p>
          <h1 id="hero-title">
            <span className="landing-mask"><span data-enter>Where complexity</span></span>
            <span className="landing-mask"><em data-enter>becomes clarity.</em></span>
          </h1>
          <p className="landing-hero-description" data-hero-support>{brand.description}</p>
          <div className="landing-hero-actions" data-hero-support>
            <LaunchLink />
            <a className="landing-text-link" href="/workflow">Explore the workflow <ArrowRight size={15} aria-hidden="true" /></a>
          </div>
        </section>
        <section id="workflow" className="landing-chapters" aria-labelledby="workflow-title">
          <div className="landing-chapter-intro" data-reveal>
            <h2 id="workflow-title">Two records.<br /><em>One review.</em></h2>
          </div>
          {chapters.map(({ title, line, text, Icon }, index) => (
            <article className="landing-chapter" data-chapter={index} key={title}>
              <i className="landing-anchor" data-filament aria-hidden="true" />
              <div className="landing-chapter-copy" data-reveal>
                <p className="landing-kicker"><Icon size={16} aria-hidden="true" /> {title}</p>
                <h3>{line}</h3>
                <p>{text}</p>
                {index === chapters.length - 1 &&
                  <a className="landing-text-link" href="/workflow">See the full workflow <ArrowRight size={16} aria-hidden="true" /></a>}
              </div>
            </article>
          ))}
        </section>
      </div>
      <LedgerVisual motion={motion} chapters={chapters} />
    </div>
  );
}

function WorkspacePreviews() {
  return <section id="product" className="landing-section landing-product landing-route-previews" aria-labelledby="product-title">
    <i className="landing-anchor" data-filament aria-hidden="true" />
    <div className="landing-wrap">
      <div className="landing-section-heading" data-reveal>
        <h2 id="product-title">From exception<br /><em>to evidence.</em></h2>
      </div>
      <div className="landing-route-grid">
        <figure className="landing-workspace-preview">
          <img src="/landing/product-ledger.webp" width="1280" height="860" loading="lazy"
            alt="FinAgent GST Reconciliation Ledger showing invoice rows, mismatches and ITC at risk" />
          <figcaption>GST Reconciliation Ledger with synthetic demo records</figcaption>
        </figure>
        <div className="landing-route-links">
          <article>
            <h3>Reconciliation workspace</h3>
            <p>See where the team compares records, follows invoice exceptions and tracks period close.</p>
            <a className="landing-text-link" href="/product">Explore the product <ArrowRight size={16} aria-hidden="true" /></a>
          </article>
          <article id="capabilities">
            <i className="landing-anchor" data-filament aria-hidden="true" />
            <h3>Agent-assisted investigation</h3>
            <p>Follow the checks an agent can run, the evidence it records and the decisions a CA approves.</p>
            <a className="landing-text-link" href="/agents">Explore the agents <ArrowRight size={16} aria-hidden="true" /></a>
          </article>
        </div>
      </div>
    </div>
  </section>;
}

function GettingStarted() {
  return (
    <section id="guide" className="landing-section landing-guide" aria-labelledby="guide-title">
      <i className="landing-anchor landing-anchor-guide-entry" data-filament aria-hidden="true" />
      <i className="landing-anchor landing-anchor-guide-end" data-filament aria-hidden="true" />
      <div className="landing-wrap landing-closing" data-reveal>
        <h2 id="guide-title">Bring the evidence<br /><em>into focus.</em></h2>
        <p>Review a seeded period, follow an exception, or open the Firm Close Board. Use only synthetic records in the public demo.</p>
        <LaunchLink />
        <a className="landing-text-link" href="/guide">Read the getting-started guide <ArrowRight size={15} aria-hidden="true" /></a>
      </div>
    </section>
  );
}

export default function LandingPage({ hash }) {
  const root = useRef(null);
  const main = useRef(null);
  const story = useRef(null);
  const motion = useRef({ progress: 0, pointerX: 0, pointerY: 0, redraw: null });

  useLayoutEffect(() => {
    if (retiredFragments.has(hash)) {
      window.history.replaceState(window.history.state, '', '/' + window.location.search);
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [hash]);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia(root.current);
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const model = motion.current;
      const beats = gsap.utils.toArray('[data-chapter]');
      if (window.scrollY < 40) {
        gsap.timeline({ defaults: { ease: 'power3.out' } })
          .from('[data-enter]', { yPercent: 94, opacity: .08, duration: .82, stagger: .16, clearProps: 'transform,opacity' })
          .from('[data-hero-support]', { y: 16, opacity: .15, duration: .58, stagger: .1, clearProps: 'transform,opacity' }, .43);
      }
      let stops = [];
      function syncLedger(trigger) {
        if (!stops.length) return;
        const scroll = gsap.utils.clamp(trigger.start, trigger.end, trigger.scroll());
        const next = stops.findIndex((stop, index) => index > 0 && scroll <= stop);
        model.progress = next < 0 ? 1 : gsap.utils.interpolate(ledgerPoses[next - 1], ledgerPoses[next],
          (scroll - stops[next - 1]) / Math.max(1, stops[next] - stops[next - 1]));
        const phase = model.progress < .18 ? 0 : model.progress < .47 ? 1 : model.progress < .79 ? 2 : 3;
        if (story.current) story.current.dataset.phase = String(phase);
        model.redraw?.();
      }
      ScrollTrigger.create({
        trigger: story.current, start: 0, endTrigger: beats.at(-1), end: 'center 52%',
        onRefresh(trigger) {
          stops = [trigger.start, ...beats.slice(0, -1).map(beat => {
            const box = beat.getBoundingClientRect();
            return box.top + trigger.scroll() + box.height / 2 - window.innerHeight * .52;
          }), trigger.end];
          syncLedger(trigger);
        },
        onUpdate: syncLedger,
      });
      gsap.fromTo('.landing-filament-live', { strokeDashoffset: 1 }, {
        strokeDashoffset: 0, ease: 'none',
        scrollTrigger: { trigger: main.current, start: 'top bottom', end: 'bottom 65%', scrub: .38 },
      });
      gsap.utils.toArray('[data-reveal]').forEach(element => {
        const heading = element.querySelector('h2, h3');
        if (!heading) return;
        const italic = heading.querySelector('em');
        const reveal = gsap.timeline({
          scrollTrigger: { trigger: element, start: 'top 87%', once: true },
          defaults: { ease: 'power2.out', immediateRender: false, clearProps: 'transform,opacity' },
        });
        reveal.from(heading, { y: 30, opacity: .2, duration: .58 });
        if (italic) reveal.from(italic, { y: 14, opacity: .32, duration: .45 }, .14);
      });
      gsap.to(main.current, {
        '--ambient-shift': '7%', '--branch-phase': -22, ease: 'none',
        scrollTrigger: { trigger: main.current, start: 'top top', end: 'bottom 65%', scrub: 1.15 },
      });
      return () => {
        model.progress = 0;
        if (story.current) story.current.dataset.phase = '0';
        model.redraw?.();
      };
    });
    return () => media.revert();
  }, []);

  return (
    <div className="landing" id="top" ref={root}>
      <ChampagneTrail />
      <a className="df-skip-link" href="#landing-main">Skip to content</a>
      <PublicNav current="home" />
      <main id="landing-main" ref={main} tabIndex={-1}>
        <Filament main={main} />
        <Story story={story} motion={motion} />
        <WorkspacePreviews />
        <GettingStarted />
      </main>
      <PublicFooter current="home" />
    </div>
  );
}
