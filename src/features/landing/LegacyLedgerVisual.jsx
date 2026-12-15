import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';

const ReconciliationScene = lazy(() => import('./ReconciliationScene.jsx'));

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
    <figure className="landing-visual">
      <div className="landing-art" ref={stage} onPointerMove={aim} onPointerLeave={() => {
        motion.current.pointerX = 0;
        motion.current.pointerY = 0;
        motion.current.redraw?.();
      }}>
        <div className="landing-art-axis" aria-hidden="true" />
        <div className="landing-art-caption"><span>Reconciliation study</span><span>PR / GSTR-2B</span></div>
        <div className="landing-art-viewport" data-live={live && ready}>
          <img className="landing-art-fallback" src="/landing/reconciliation-study.webp"
            alt="Exploded graphite and platinum instrument with layered ledger plates and champagne connections"
            width="1536" height="1024" fetchPriority="high" />
          {live && (
            <SceneBoundary onFailure={showFallback}>
              <Suspense fallback={null}>
                <ReconciliationScene motion={motion} onReady={showScene} onLost={showFallback} />
              </Suspense>
            </SceneBoundary>
          )}
        </div>
        <div className="landing-art-bottom">
          <div className="landing-art-phases" aria-hidden="true">
            {chapters.map(chapter => <span key={chapter.title}><strong>{chapter.title}</strong></span>)}
          </div>
          <span>Concept study</span>
        </div>
      </div>
      <figcaption className="landing-figure-caption">Purchase Register × GSTR-2B</figcaption>
    </figure>
  );
}
