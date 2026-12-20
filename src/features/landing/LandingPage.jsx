import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ChevronRight, FileCheck2, FileInput, PanelsTopLeft, ScanSearch } from 'lucide-react';
import { LaunchLink, PublicFooter, PublicNav } from './PublicChrome.jsx';
import './office-landing.css';

const preview = [
  {
    client: 'Sample client A',
    clientHi: 'नमूना ग्राहक A',
    work: 'Client intake',
    workHi: 'दस्तावेज़ संग्रह',
    owner: 'A. Shah',
    status: 'Awaiting files',
    statusHi: 'फ़ाइल प्रतीक्षित',
    Icon: FileInput,
    title: 'The purchase register is in. GSTR-2B is still outstanding.',
    titleHi: 'खरीद रजिस्टर प्राप्त हो गया है। GSTR-2B अभी शेष है।',
    text: 'See what the client has uploaded, open the import receipt and check which files are still due.',
    textHi: 'ग्राहक द्वारा अपलोड की गई फ़ाइलें देखें, आयात रसीद खोलें और जाँचें कि कौन-से दस्तावेज़ अभी बाकी हैं।',
    draftLabel: 'Synthetic intake note (Hindi)',
    draftLabelHi: 'सिंथेटिक संग्रह टिप्पणी',
    draft: 'खरीद रजिस्टर प्राप्त। अवधि मार्च 2026 के लिए GSTR-2B फ़ाइल प्रतीक्षित है।',
    href: '/docs/gst-reconciliation#import-formats',
    label: 'See how intake works',
    labelHi: 'संग्रह प्रक्रिया देखें',
  },
  {
    client: 'Sample client B',
    clientHi: 'नमूना ग्राहक B',
    work: 'Invoice review',
    workHi: 'चालान समीक्षा',
    owner: 'R. Das',
    status: 'Review needed',
    statusHi: 'समीक्षा आवश्यक',
    Icon: ScanSearch,
    title: 'The register and GSTR-2B disagree.',
    titleHi: 'खरीद रजिस्टर और GSTR-2B में अंतर है।',
    text: 'Compare the source rows, see what the agent checked and review the draft before a CA approves supplier outreach.',
    textHi: 'मूल प्रविष्टियों की तुलना करें, एजेंट की जाँच देखें और आपूर्तिकर्ता को भेजने से पहले CA स्वीकृति हेतु ड्राफ्ट की समीक्षा करें।',
    draftLabel: 'Synthetic outreach draft (CA approves before send)',
    draftLabelHi: 'आपूर्तिकर्ता ड्राफ्ट (भेजने से पहले CA स्वीकृति आवश्यक)',
    draft: 'कृपया INV-102 (₹21,240 बनाम ₹20,640) के लिए संशोधित GSTR-1 विवरण साझा करें।',
    href: '/agents',
    label: 'Explore an investigation',
    labelHi: 'जाँच प्रक्रिया देखें',
  },
  {
    client: 'Sample client C',
    clientHi: 'नमूना ग्राहक C',
    work: 'Close pack',
    workHi: 'क्लोज़ पैक',
    owner: 'S. Rao',
    status: 'Awaiting CA',
    statusHi: 'CA स्वीकृति शेष',
    Icon: FileCheck2,
    title: 'The evidence is ready for CA review.',
    titleHi: 'साक्ष्य CA समीक्षा के लिए तैयार हैं।',
    text: 'Open the close pack with the source rows and recorded decisions. The CA signs the version they reviewed.',
    textHi: 'मूल प्रविष्टियों और दर्ज निर्णयों के साथ क्लोज़ पैक खोलें। CA समीक्षित संस्करण पर ही हस्ताक्षर करते हैं।',
    draftLabel: 'Synthetic close-pack summary (Hindi)',
    draftLabelHi: 'सिंथेटिक क्लोज़-पैक सारांश',
    draft: 'सभी साक्ष्य संलग्न हैं। अंतिम हस्ताक्षर केवल CA द्वारा समीक्षा के बाद ही मान्य होगा।',
    href: '/docs/reports-close-packs',
    label: 'See how sign-off works',
    labelHi: 'हस्ताक्षर प्रक्रिया देखें',
  },
];

function ParticleField() {
  const canvas = useRef(null);
  useEffect(() => {
    const field = canvas.current;
    const ctx = field.getContext('2d');
    if (!ctx) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    function draw(pointer = 0) {
      const { clientWidth: width, clientHeight: height } = field;
      if (!width || !height || motion.matches) return;
      const ratio = Math.min(devicePixelRatio, 2);
      field.width = Math.round(width * ratio);
      field.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const mobile = width < 640;
      for (const side of [-1, 1]) {
        for (let row = 0; row < 21; row++) {
          for (let col = 0; col < 70; col++) {
            const t = col / 69;
            const wave = Math.sin(t * 5.7 + row * .09 + side * .5 + pointer);
            const depth = Math.cos(t * 5.7 + row * .09);
            const x = mobile ? width * t : width * (side < 0 ? t * .33 : 1 - t * .33);
            const y = mobile
              ? height * ((side < 0 ? .08 : .91) + .065 * wave + (row - 10) * .005)
              : height * (.47 + .26 * wave + (row - 10) * .017);
            const isDark = document.documentElement.dataset.theme === 'dark';
            ctx.fillStyle = (row + col) % 5 === 0
              ? (isDark ? '#b69eff' : '#6d4aff')
              : (isDark ? '#9db6ff' : '#3559df');
            ctx.globalAlpha = (mobile ? .62 : Math.min(1, (1 - t) * 1.35)) * (.25 + depth * .14);
            ctx.fillRect(x, y, 1.4 + depth * .45, 1.9 + depth * .75);
          }
        }
      }
    }
    function queue(pointer = 0) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => draw(pointer));
    }
    const resize = new ResizeObserver(() => queue());
    resize.observe(field);
    const hero = field.parentElement;
    function move(event) {
      if (event.pointerType === 'mouse' && !motion.matches) queue(event.clientX / window.innerWidth - .5);
    }
    function reset() { queue(); }
    hero.addEventListener('pointermove', move);
    hero.addEventListener('pointerleave', reset);
    motion.addEventListener('change', reset);
    window.addEventListener('decisionforge:theme', reset);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      hero.removeEventListener('pointermove', move);
      hero.removeEventListener('pointerleave', reset);
      motion.removeEventListener('change', reset);
      window.removeEventListener('decisionforge:theme', reset);
    };
  }, []);
  return <canvas className="office-particles" ref={canvas} aria-hidden="true" />;
}

function CloseBoard() {
  const [selected, setSelected] = useState(0);
  const [lang, setLang] = useState('en');
  const isHindi = lang === 'hi';

  return (
    <section className="office-board" id="office" aria-labelledby="office-board-title">
      <header className="office-board-header">
        <div className="office-board-title-group">
          <h2 id="office-board-title"><PanelsTopLeft size={21} aria-hidden="true" /> Firm Close Board</h2>
          <p lang={isHindi ? 'hi' : undefined}>{isHindi ? 'मार्च 2026 · सिंथेटिक उदाहरण' : 'March 2026 · Synthetic example'}</p>
        </div>
        <div className="office-lang-switch" role="group" aria-label="Workspace preview language">
          <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>EN</button>
          <button type="button" lang="hi" aria-pressed={lang === 'hi'} onClick={() => setLang('hi')}>हिन्दी</button>
        </div>
      </header>
      <div className="office-work" lang={isHindi ? 'hi' : undefined}>
        <div className="office-list" role="group" aria-label="Sample client periods">
          <div className="office-row office-columns" aria-hidden="true">
            <span>{isHindi ? 'ग्राहक' : 'Client'}</span>
            <span>{isHindi ? 'कार्य' : 'Work'}</span>
            <span>{isHindi ? 'समीक्षक' : 'Owner'}</span>
            <span>{isHindi ? 'स्थिति' : 'Status'}</span>
          </div>
          {preview.map(({ client, clientHi, work, workHi, owner, status, statusHi, Icon }, index) => (
            <button type="button" className="office-row" key={client} aria-pressed={selected === index}
              aria-controls={'office-detail-' + index} onClick={() => setSelected(index)}>
              <strong><Icon size={17} aria-hidden="true" />{isHindi ? clientHi : client}</strong>
              <span>{isHindi ? workHi : work}</span>
              <span className="office-owner">{owner}</span>
              <span className={'office-state office-state-' + index}>{isHindi ? statusHi : status}</span>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          ))}
        </div>
        <div className="office-details" aria-live="polite">
          {preview.map((item, index) => (
            <article key={item.client} id={'office-detail-' + index} hidden={selected !== index}>
              <p className="office-label">
                {isHindi ? `${item.clientHi} / ${item.workHi}` : `${item.client} / ${item.work}`}
              </p>
              <h3>{isHindi ? item.titleHi : item.title}</h3>
              <p>{isHindi ? item.textHi : item.text}</p>
              <div className="office-draft-sample" lang="hi">
                <span>{isHindi ? item.draftLabelHi : item.draftLabel}</span>
                {item.draft}
              </div>
              <a className="office-link" href={item.href}>
                {isHindi ? item.labelHi : item.label} <ArrowRight size={17} aria-hidden="true" />
              </a>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function LandingPage({ hash }) {
  useLayoutEffect(() => {
    if (!hash || hash === '#top') return;
    const target = document.getElementById(hash.slice(1));
    target?.scrollIntoView({ behavior: 'instant', block: 'start' });
  }, [hash]);

  return (
    <div className="office-landing public-surface" id="top">
      <a className="df-skip-link" href="#landing-main">Skip to content</a>
      <PublicNav current="home" />
      <main id="landing-main" tabIndex={-1}>
        <section className="office-hero" id="overview">
          <ParticleField />
          <p className="office-hero-kicker"><span aria-hidden="true" /> Prototype on synthetic data</p>
          <h1>Client work, from<br />intake to sign-off.</h1>
          <p>One workspace for CA firms to collect documents, review GST exceptions and see what’s holding up each client’s monthly close.</p>
          <div className="office-actions">
            <a className="office-button" href="#office">Explore the firm <ArrowDown size={17} aria-hidden="true" /></a>
            <LaunchLink />
          </div>
        </section>
        <div id="workflow" className="office-anchor-section">
          <CloseBoard />
        </div>
        <div id="product" className="office-anchor-section">
          <section className="office-spread" id="investigation">
            <div>
              <p className="office-label">For associates</p>
              <h2>Which invoices need a closer look?</h2>
              <p>Compare the purchase register with GSTR-2B. Open an exception to see the source rows, investigation steps and proposed supplier message.</p>
              <a className="office-link" href="/agents">Inspect an investigation <ArrowRight size={17} aria-hidden="true" /></a>
            </div>
            <div className="office-shot">
              <img src="/landing/product-invoice.webp" width="1280" height="860" loading="lazy"
                alt="Synthetic invoice case showing a difference between the two tax records" />
            </div>
          </section>
        </div>
        <div id="capabilities" className="office-anchor-section">
          <section className="office-spread office-review" id="review">
            <div>
              <p className="office-label">For CA reviewers</p>
              <h2>What changed since the last review?</h2>
              <p>A CA approves every supplier email and reminder before either can be queued. When fresh evidence arrives, review the updated close pack before signing.</p>
              <a className="office-link" href="/docs/reports-close-packs">Explore close packs <ArrowRight size={17} aria-hidden="true" /></a>
            </div>
            <div className="office-shot">
              <img src="/landing/product-close-board.webp" width="1280" height="860" loading="lazy"
                alt="Synthetic Firm Close Board showing coverage and outstanding work by period" />
            </div>
          </section>
        </div>
        <div id="guide" className="office-anchor-section">
          <section className="office-ending" id="start">
            <h2>Follow a case from start to finish.</h2>
            <p>Use synthetic records to explore client intake, supplier follow-up and CA sign-off.</p>
            <div className="office-actions">
              <LaunchLink />
              <a className="office-link" href="/guide">Read the demo guide <ArrowRight size={17} aria-hidden="true" /></a>
            </div>
          </section>
        </div>
      </main>
      <PublicFooter current="home" />
    </div>
  );
}
