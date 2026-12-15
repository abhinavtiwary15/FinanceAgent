import { useEffect, useRef } from 'react';

const motionQuery = '(prefers-reduced-motion: no-preference)';
const coarseQuery = '(pointer: coarse)';
const lifetime = 515;
const capacity = 50;

export default function ChampagneTrail() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const motionMedia = window.matchMedia(motionQuery);
    const coarseMedia = window.matchMedia(coarseQuery);
    const eligible = () => motionMedia.matches && !coarseMedia.matches;
    const canvas = canvasRef.current;
    const context = canvas.getContext('2d');
    if (!context) return;
    const particles = [];
    let frame = 0;
    let width = 0;
    let height = 0;
    let lastParticle = null;

    function clear() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      lastParticle = null;
      particles.length = 0;
      context.clearRect(0, 0, width, height);
    }

    function resize() {
      if (!eligible()) return;
      clear();
      const scale = Math.min(devicePixelRatio || 1, 1.5);
      width = innerWidth;
      height = innerHeight;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
    }

    function draw(now) {
      frame = 0;
      context.clearRect(0, 0, width, height);
      for (let index = particles.length - 1; index >= 0; index -= 1) {
        const particle = particles[index];
        const age = Math.max(0, (now - particle.time) / lifetime);
        if (age >= 1) {
          particles.splice(index, 1);
          continue;
        }
        const shimmer = 0.82 + 0.18 * ((Math.sin(now / 150 + particle.phase) + 1) / 2);
        const opacity = (1 - age) ** 2 * particle.opacity * shimmer;
        const x = particle.x + particle.drift * age;
        const y = particle.y + 6 * age;
        context.fillStyle = 'rgba(25, 28, 26,' + opacity * 0.24 + ')';
        context.fillRect(x - .35, y - .35, particle.size + .7, particle.size + .7);
        context.fillStyle = 'rgba(179, 154, 101,' + opacity + ')';
        context.fillRect(x, y, particle.size, particle.size);
        if (particle.glint) {
          context.fillStyle = 'rgba(252, 251, 248,' + opacity * 0.7 + ')';
          context.fillRect(x + particle.size * .3, y + particle.size * .3, .65, .65);
          context.fillRect(x - .8, y + particle.size * .5, particle.size + 1.6, .45);
        }
      }
      if (particles.length) frame = requestAnimationFrame(draw);
    }

    function follow(event) {
      if (!eligible() || document.hidden || event.pointerType !== 'mouse') return;
      const { clientX: x, clientY: y } = event;
      const now = performance.now();
      if (lastParticle && (now - lastParticle.time < 20 || Math.hypot(x - lastParticle.x, y - lastParticle.y) < 7)) return;
      lastParticle = { x, y, time: now };
      if (particles.length === capacity) particles.shift();
      particles.push({
        x: x + (Math.random() - .5) * 6,
        y: y + (Math.random() - .5) * 6,
        time: now,
        drift: (Math.random() - .5) * 5,
        size: 1.05 + Math.random() * 1.52,
        opacity: .3 + Math.random() * .43,
        phase: Math.random() * Math.PI * 2,
        glint: Math.random() < .28,
      });
      if (!frame) frame = requestAnimationFrame(draw);
    }

    function update() {
      if (!eligible() || document.hidden) clear();
      else resize();
    }

    motionMedia.addEventListener('change', update);
    coarseMedia.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', follow, { passive: true });
    update();
    return () => {
      clear();
      motionMedia.removeEventListener('change', update);
      coarseMedia.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', follow);
    };
  }, []);

  return <canvas className="landing-champagne-trail" ref={canvasRef} aria-hidden="true" />;
}
