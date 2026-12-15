import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';

const FinancialLedgerScene = lazy(() => import('./FinancialLedgerScene.jsx'));

class SceneBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure(); }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function LedgerVisual({ motion, chapters }) {
  const stage = useRef(null);
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);
  const [lost, setLost] = useState(false);

  useEffect(() => {
    const richMotion = window.matchMedia('(prefers-reduced-motion: no-preference) and (min-width: 48.01rem)');
    function update() {
      if (!richMotion.matches) { setEnabled(false); setReady(false); return; }
      const probe = document.createElement('canvas').getContext('webgl2');
      probe?.getExtension('WEBGL_lose_context')?.loseContext();
      setEnabled(Boolean(probe));
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      update();
      richMotion.addEventListener('change', update);
      observer.disconnect();
    }, { rootMargin: '120px' });
    observer.observe(stage.current);
    return () => {
      richMotion.removeEventListener('change', update);
      observer.disconnect();
    };
  }, []);

  function aim(event) {
    if (event.pointerType !== 'mouse' || !motion.current.redraw) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    motion.current.pointerX = (event.clientX - bounds.left) / bounds.width - .5;
    motion.current.pointerY = (event.clientY - bounds.top) / bounds.height - .5;
    motion.current.redraw();
  }

  const live = enabled && !lost;
  const showFallback = useCallback(() => { setLost(true); setReady(false); }, []);
  const showScene = useCallback(() => setReady(true), []);

  return (
    <figure className="landing-visual landing-financial-visual">
      <div className="landing-art" ref={stage} onPointerMove={aim} onPointerLeave={() => {
        motion.current.pointerX = 0;
        motion.current.pointerY = 0;
        motion.current.redraw?.();
      }}>
        <div className="landing-art-caption"><span>Invoice reconciliation</span><span>Synthetic entries</span></div>
        <div className="landing-art-viewport" data-live={live && ready}>
          <img className="landing-art-fallback" src="/landing/financial-ledger.webp"
            alt="Purchase Register and GSTR-2B side by side, with the different amounts for invoice INV-102 marked in red"
            width="523" height="339" fetchPriority="high" />
          {live && (
            <SceneBoundary onFailure={showFallback}>
              <Suspense fallback={null}>
                <FinancialLedgerScene motion={motion} onReady={showScene} onLost={showFallback} />
              </Suspense>
            </SceneBoundary>
          )}
        </div>
        <div className="landing-art-bottom" aria-hidden="true">
          {live && ready ? <div className="landing-art-phases">
            {chapters.map(chapter => <span key={chapter.title}><strong>{chapter.title}</strong></span>)}
          </div> : <p>INV-102 · Amount mismatch</p>}
        </div>
      </div>
      <figcaption className="landing-figure-caption">Illustrative Purchase Register and GSTR-2B reconciliation</figcaption>
    </figure>
  );
}
