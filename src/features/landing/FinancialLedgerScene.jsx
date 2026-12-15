import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { CanvasTexture, MathUtils, SRGBColorSpace } from 'three';

const paper = '#eee8d6';
const ink = '#202b25';
const rule = '#b4ae98';
const emerald = '#285744';
const red = '#864335';
const gold = '#a5844c';
const paperWidth = 2.65;
const paperHeight = 3.42;
const preludeEnd = .075;
const idleFrameInterval = 1000 / 30;
const invoices = [
  ['INV-101', 'Aster Supply', '12,600'],
  ['INV-102', 'Cedar Paper', '21,240'],
  ['INV-103', 'Slate Tools', '8,850'],
  ['INV-104', 'Harbour Parts', '15,930'],
];

function faceTexture(draw) {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 824;
  draw(canvas.getContext('2d'), canvas.width, canvas.height);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function text(ctx, value, x, y, size, { color = ink, font = 'sans-serif', weight = 400, align = 'left' } = {}) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.textAlign = align;
  ctx.fillText(value, x, y);
}

function line(ctx, x, y, end, color = rule) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, end - x, 2);
}

function sheet(ctx, width, height, heading, reference) {
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ded5bb';
  ctx.fillRect(0, 0, 14, height);
  ctx.fillStyle = emerald;
  ctx.fillRect(43, 52, 46, 46);
  text(ctx, 'F', 58, 85, 26, { color: paper, font: 'Georgia', weight: 700 });
  text(ctx, reference, 602, 81, 17, { color: emerald, align: 'right', font: 'monospace' });
  text(ctx, heading, 43, 177, 56, { font: 'Georgia' });
  line(ctx, 43, 202, 597, gold);
  text(ctx, 'MAR 2026  /  SYNTHETIC RECORD', 43, 240, 19, { color: emerald, font: 'monospace', weight: 700 });
}

function accountFace(kind) {
  return faceTexture((ctx, width, height) => {
    const statement = kind === 'statement';
    const ledger = kind === 'ledger';
    const heading = ledger ? 'Verified ledger' : statement ? 'GSTR-2B' : 'Purchase Register';
    sheet(ctx, width, height, heading, ledger ? 'CLOSE / 01' : statement ? 'SOURCE / 02' : 'SOURCE / 01');
    text(ctx, 'INVOICE', 44, 300, 17, { font: 'monospace', weight: 700 });
    text(ctx, 'SUPPLIER', 221, 300, 17, { font: 'monospace', weight: 700 });
    text(ctx, 'INR', 595, 300, 17, { align: 'right', font: 'monospace', weight: 700 });
    line(ctx, 43, 317, 597, gold);
    invoices.forEach(([reference, supplier, amount], index) => {
      const y = 368 + index * 68;
      const amended = statement && index === 1 ? '20,640' : amount;
      text(ctx, reference, 44, y, 25, { font: 'monospace', weight: 700 });
      text(ctx, supplier, 221, y, 23);
      text(ctx, amended, 595, y, 26, { align: 'right', font: 'monospace' });
      line(ctx, 43, y + 20, 597);
    });
    if (ledger) {
      ctx.fillStyle = emerald;
      ctx.fillRect(43, 640, 554, 75);
      text(ctx, '✓  CA APPROVAL RECORDED', 67, 688, 26, { color: paper, font: 'monospace', weight: 700 });
    } else {
      text(ctx, statement ? 'SUPPLIER STATEMENT EXTRACT' : 'FIRM REGISTER EXTRACT', 43, 687, 18, { color: emerald, font: 'monospace', weight: 700 });
    }
    line(ctx, 43, 751, 597, gold);
    text(ctx, 'FINAGENT  /  RECONCILIATION WORKING PAPER', 43, 784, 16, { font: 'monospace' });
  });
}

function evidenceFace() {
  return faceTexture((ctx, width, height) => {
    sheet(ctx, width, height, 'Evidence file', 'CASE / 102');
    text(ctx, 'INV-102', 43, 332, 45, { font: 'Georgia' });
    text(ctx, 'Purchase Register', 43, 399, 25);
    text(ctx, '21,240', 596, 399, 27, { align: 'right', font: 'monospace' });
    line(ctx, 43, 420, 596);
    text(ctx, 'GSTR-2B extract', 43, 476, 25);
    text(ctx, '20,640', 596, 476, 27, { align: 'right', font: 'monospace' });
    line(ctx, 43, 498, 596);
    text(ctx, 'Difference', 43, 553, 25, { color: red, weight: 700 });
    text(ctx, '600', 596, 553, 27, { color: red, align: 'right', font: 'monospace', weight: 700 });
    ctx.fillStyle = '#d8e2d2';
    ctx.fillRect(43, 621, 553, 115);
    text(ctx, 'SUPPORTING EVIDENCE', 65, 663, 20, { color: emerald, font: 'monospace', weight: 700 });
    text(ctx, 'Corrected statement confirms 21,240.', 65, 703, 24);
  });
}

function Sheet({ texture, depth = .04 }) {
  return <>
    <mesh>
      <boxGeometry args={[paperWidth, paperHeight, depth]} />
      <meshStandardMaterial color="#c5bba2" roughness={.79} />
    </mesh>
    <mesh position-z={depth / 2 + .002} receiveShadow>
      <planeGeometry args={[paperWidth, paperHeight]} />
      <meshStandardMaterial map={texture} roughness={.88} />
    </mesh>
  </>;
}

function RowAccent({ materialRef }) {
  return <mesh position={[0, -.096, .028]} renderOrder={1}>
    <planeGeometry args={[2.32, .24]} />
    <meshBasicMaterial ref={materialRef} color={red} transparent opacity={0} depthWrite={false} />
  </mesh>;
}

function Artwork({ motion, onReady, onLost }) {
  const { gl, invalidate } = useThree();
  const records = useRef([]);
  const highlights = useRef([]);
  const evidence = useRef(null);
  const binding = useRef(null);
  const group = useRef(null);
  const rowLinks = useRef(null);
  const began = useRef(false);
  const preludeTime = useRef(0);
  const faces = useMemo(() => [accountFace('register'), accountFace('statement'), evidenceFace(), accountFace('ledger')], []);

  useEffect(() => () => faces.forEach(face => face.dispose()), [faces]);
  useEffect(() => {
    let visible = true;
    let idleTimer;
    const canvas = gl.domElement;
    function stopIdle() {
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    function redraw() {
      if (!visible || document.hidden) {
        stopIdle();
        return;
      }
      invalidate();
      // Request idle frames only for the visible prelude. The four stages stay demand-rendered.
      if (motion.current.progress >= preludeEnd) stopIdle();
      else if (idleTimer === undefined) {
        idleTimer = window.setTimeout(() => {
          idleTimer = undefined;
          redraw();
        }, idleFrameInterval);
      }
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; redraw(); });
    const lost = event => { event.preventDefault(); stopIdle(); onLost(); };
    observer.observe(canvas);
    motion.current.redraw = redraw;
    canvas.addEventListener('webglcontextlost', lost);
    document.addEventListener('visibilitychange', redraw);
    redraw();
    return () => {
      stopIdle();
      motion.current.redraw = null;
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      document.removeEventListener('visibilitychange', redraw);
    };
  }, [gl, invalidate, motion, onLost]);

  useFrame(({ camera, size }, delta) => {
    const { progress, pointerX, pointerY } = motion.current;
    const prelude = 1 - MathUtils.smoothstep(progress, .027, preludeEnd);
    const opening = prelude * (1 - Math.exp(-progress / .0036));
    if (prelude > 0) preludeTime.current += Math.min(delta, .055);
    const drift = preludeTime.current * Math.PI * 2 / 9;
    const lift = Math.sin(drift) * prelude;
    const turn = Math.sin(drift * .73 + .6) * prelude;
    const approach = 1 - (1 - MathUtils.clamp(progress / .1, 0, 1)) ** 2;
    const align = MathUtils.smoothstep(progress, .075, .31);
    const investigate = MathUtils.smoothstep(progress, .4, .62);
    const approve = MathUtils.smoothstep(progress, .72, .97);
    const sourcesBehind = MathUtils.smoothstep(progress, .8, .99);
    const frame = Math.max(1, 1.15 * size.height / size.width);
    camera.position.set(pointerX * .42 + .18 * approve - .19 * opening, .35 - pointerY * .3 + .13 * opening,
      (10.9 - .38 * approach - .12 * approve - .13 * opening) * frame);
    camera.lookAt(0, 0, 0);
    group.current.position.set(.023 * turn, .052 * lift, 0);
    group.current.rotation.set(-.12 + pointerY * .1 - .042 * opening + .017 * lift,
      -.09 + pointerX * .14 + .08 * opening + .026 * turn, -.025 + .018 * opening + .012 * lift);

    records.current.forEach((record, index) => {
      const side = index === 0 ? -1 : 1;
      const offset = 1.61 - .06 * approach - .15 * align + .39 * investigate + .09 * opening;
      record.position.set(side * MathUtils.lerp(offset, .065, approve), side * (.22 * (1 - align) + .09 * investigate),
        -.18 * investigate - sourcesBehind * .95 - index * .06 + side * .095 * opening);
      record.rotation.set(.045 * (1 - align), side * (.22 * (1 - align) + .2 * investigate * (1 - approve) + .095 * opening),
        side * (((-.12 + .04 * approach) * (1 - align) + .052 * investigate) * (1 - approve) - .035 * opening));
      record.scale.setScalar(1 - .14 * investigate * (1 - approve));
      highlights.current[index].opacity = .27 * align * (1 - approve);
    });
    const connect = align * (1 - investigate);
    rowLinks.current.visible = connect > .05;
    rowLinks.current.scale.x = .15 + .85 * connect;

    const evidenceScale = investigate * (1 - approve);
    evidence.current.visible = evidenceScale > .01;
    evidence.current.position.set(-.05, MathUtils.lerp(-.68, .04, evidenceScale), .76);
    evidence.current.rotation.z = -.09 * evidenceScale;
    evidence.current.scale.setScalar(evidenceScale * .96);

    binding.current.visible = approve > .05;
    binding.current.position.set(.08, -.72 * (1 - approve), MathUtils.lerp(-1.15, .68, approve));
    binding.current.scale.setScalar(.68 + .45 * approve);
    binding.current.rotation.set(.04, -.14 * approve, -.09 * approve);

    if (!began.current) {
      began.current = true;
      queueMicrotask(onReady);
    }
  });

  return <>
    <hemisphereLight args={['#fff7e4', '#56635b', 1.35]} />
    <directionalLight color="#fff1d2" intensity={1.65} position={[-4, 5, 7]} castShadow
      shadow-mapSize={[1024, 1024]} shadow-camera-left={-4} shadow-camera-right={4}
      shadow-camera-top={4} shadow-camera-bottom={-4} shadow-normalBias={.025} />
    <directionalLight color="#b7e5d0" intensity={.65} position={[4, -1, 3]} />
    <group ref={group}>
      {faces.slice(0, 2).map((face, index) => (
        <group key={face.uuid} ref={object => { records.current[index] = object; }}>
          <Sheet texture={face} />
          <RowAccent materialRef={material => { highlights.current[index] = material; }} />
        </group>
      ))}
      <group ref={rowLinks} visible={false} position-z={-.02}>
        {invoices.map(([invoice], index) => <mesh key={invoice} position-y={.18 - index * .282}>
          <planeGeometry args={[.28, index === 1 ? .025 : .012]} />
          <meshBasicMaterial color={index === 1 ? '#bd7763' : '#7a9c83'} />
        </mesh>)}
      </group>
      <group ref={evidence} visible={false}>
        <mesh castShadow>
          <planeGeometry args={[paperWidth - .015, paperHeight - .015]} />
          <meshBasicMaterial colorWrite={false} depthWrite={false} />
        </mesh>
        <Sheet texture={faces[2]} depth={.07} />
      </group>
      <group ref={binding} visible={false}>
        <mesh position={[-.08, 0, -.19]}>
          <boxGeometry args={[3.03, 3.72, .31]} />
          <meshStandardMaterial color="#23493c" roughness={.56} metalness={.2} />
        </mesh>
        <mesh position={[-1.47, 0, -.02]}>
          <boxGeometry args={[.16, 3.72, .11]} />
          <meshStandardMaterial color="#b99a60" roughness={.38} metalness={.46} />
        </mesh>
        {[-1.15, 0, 1.15].map(y => <mesh key={y} position={[-1.42, y, .045]}>
          <boxGeometry args={[.12, .025, .03]} />
          <meshStandardMaterial color="#6f5730" roughness={.4} metalness={.4} />
        </mesh>)}
        <Sheet texture={faces[3]} depth={.17} />
      </group>
    </group>
  </>;
}

export default function FinancialLedgerScene({ motion, onReady, onLost }) {
  return <div className="landing-scene-canvas" aria-hidden="true">
    <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="soft"
      camera={{ fov: 35, near: .1, far: 35, position: [0, .35, 10.9] }}
      gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}>
      <Artwork motion={motion} onReady={onReady} onLost={onLost} />
    </Canvas>
  </div>;
}
