import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer } from '@react-three/drei';
import { useEffect, useMemo, useRef } from 'react';
import {
  BufferGeometry, CatmullRomCurve3, DataTexture, ExtrudeGeometry, Float32BufferAttribute, LineBasicMaterial, LinearFilter,
  MeshPhysicalMaterial, MeshStandardMaterial, Path, RepeatWrapping, Shape, TubeGeometry, Vector3,
} from 'three';

const layers = [-2, -1, 0, 1, 2];
const frameProfile = [
  [.62, -1.53], [-1.73, -1.53], [-2.49, -.88], [-2.49, .89], [-1.76, 1.53], [.62, 1.53],
  [.62, .96], [-1.42, .96], [-1.91, .55], [-1.91, -.55], [-1.42, -.96], [.62, -.96],
];
const plateProfile = [[-1.58, -.77], [1.38, -.77], [1.62, -.53], [1.62, .55], [1.39, .77], [-1.58, .77], [-1.82, .51], [-1.82, -.53]];

function polygon(coordinates, Type = Shape) {
  const shape = new Type();
  coordinates.forEach(([x, y], i) => i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y));
  return shape.closePath();
}

function cutout(shape, x, y, w, h) {
  const r = Math.min(h, w) * .36;
  shape.holes.push(polygon([
    [x + r, y], [x + w - r, y], [x + w, y + r], [x + w, y + h - r],
    [x + w - r, y + h], [x + r, y + h], [x, y + h - r], [x, y + r],
  ], Path));
}

function extrude(shape, depth, bevel) {
  return new ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, steps: 1, curveSegments: 5 });
}

function buildEngraving(kind) {
  const points = [];
  const line = (x, y, endX, endY) => points.push(x, y, 0, endX, endY, 0);
  if (kind === 'frame') {
    for (let i = 0; i < 41; i++) {
      const y = -.51 + i * .025;
      line(-2.41, y, -2.01, y + .036);
    }
    line(-1.56, .996, .48, .996);
    line(-1.56, -.996, .48, -.996);
  } else {
    for (let row = 0; row < 13; row++) {
      const y = .59 - row * .092;
      for (const x of [-1.53, -.98, -.42, .14, .67]) {
        line(x, y, x + (row % 3 ? .32 : .46), y);
      }
    }
    line(-1.54, -.65, 1.31, -.65);
  }
  return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3));
}

function color(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function brushedRoughness() {
  const width = 128;
  const height = 128;
  const texture = new DataTexture(new Uint8Array(width * height * 4), width, height);
  let seed = 977;
  for (let y = 0; y < height; y++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const grain = 152 + (seed >>> 25) * .25;
    for (let x = 0; x < width; x++) texture.image.data[(y * width + x) * 4 + 1] = grain + Math.sin(x / 20 + y * .3) * 5;
  }
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.repeat.set(.8, 1.3);
  texture.needsUpdate = true;
  return texture;
}

function buildModel() {
  const frameShape = polygon(frameProfile);
  for (const y of [-1.39, 1.1]) cutout(frameShape, -1.49, y, 1.45, .26);
  const plateShape = polygon(plateProfile);
  for (let row = 0; row < 8; row++) {
    for (const column of [1.05, 1.29]) cutout(plateShape, column, -.51 + row * .135, .12, .038);
  }
  const rail = new CatmullRomCurve3([
    [-2.02, -.55], [-1.56, -.85], [-.89, -.85], [-.50, -.73], [.10, -.73], [.55, -.51],
  ].map(([x, y]) => new Vector3(x, y, .02)));
  const brush = brushedRoughness();
  return {
    brush,
    frame: extrude(frameShape, .25, .046),
    plate: extrude(plateShape, .074, .022),
    frameEngraving: buildEngraving('frame'),
    plateEngraving: buildEngraving('plate'),
    rail: new TubeGeometry(rail, 44, .013, 6, false),
    graphite: new MeshPhysicalMaterial({ color: color('--sculpture-graphite'), metalness: .86, roughness: .39, roughnessMap: brush, anisotropy: .62, clearcoat: .26, envMapIntensity: 1.1 }),
    edge: new MeshPhysicalMaterial({ color: color('--sculpture-edge'), metalness: .84, roughness: .19, clearcoat: .38, envMapIntensity: 1.15 }),
    ledger: new MeshPhysicalMaterial({ color: color('--sculpture-ledger'), metalness: .79, roughness: .42, roughnessMap: brush, anisotropy: .47, envMapIntensity: .95 }),
    etched: new LineBasicMaterial({ color: '#E2D8BE', transparent: true, opacity: .52 }),
    data: new MeshStandardMaterial({ color: color('--color-champagne'), emissive: color('--color-champagne'), emissiveIntensity: .6, roughness: .38 }),
    contact: new MeshStandardMaterial({ color: color('--color-emerald'), emissive: '#557A65', emissiveIntensity: .38, metalness: .35, roughness: .28 }),
  };
}

function Artwork({ motion, onReady, onLost }) {
  const { gl, invalidate } = useThree();
  const assembly = useRef(null);
  const frames = useRef([]);
  const plates = useRef([]);
  const started = useRef(false);
  const model = useMemo(buildModel, []);

  useEffect(() => () => Object.values(model).forEach(resource => resource.dispose()), [model]);
  useEffect(() => {
    const canvas = gl.domElement;
    let onScreen = true;
    const redraw = () => { if (onScreen && !document.hidden) invalidate(); };
    const handleLost = event => { event.preventDefault(); onLost(); };
    const observer = new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; redraw(); });
    observer.observe(canvas);
    motion.current.redraw = redraw;
    canvas.addEventListener('webglcontextlost', handleLost);
    document.addEventListener('visibilitychange', redraw);
    redraw();
    return () => {
      motion.current.redraw = null;
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', handleLost);
      document.removeEventListener('visibilitychange', redraw);
    };
  }, [gl, invalidate, motion, onLost]);

  useFrame(({ camera, size }) => {
    const { progress, pointerX, pointerY } = motion.current;
    const opening = Math.sin(Math.PI * progress);
    const closing = Math.max(0, (progress - .48) / .52);
    const offset = .35 + .54 * opening - .31 * closing;
    const framing = Math.max(1, size.height / Math.max(1, size.width) * 1.13);
    camera.position.set(3.05 - progress * 2.1 + pointerX * .58, 2.54 + opening * .6 - pointerY * .34,
      (9.9 + opening * .65) * framing);
    camera.lookAt(0, 0, 0);
    assembly.current.rotation.set(-.20 + opening * .14, -.32 + closing * .14, .31 + opening * .20 - closing * .14);
    frames.current.forEach((group, side) => {
      if (!group) return;
      const direction = side === 0 ? -1 : 1;
      group.position.set(direction * offset, direction * (.21 + opening * .26) * (1 - closing), direction * opening * .13);
      group.rotation.set(direction * opening * .22, direction * opening * .32, (side === 0 ? 0 : Math.PI) + direction * opening * .1);
    });
    plates.current.forEach((plate, i) => {
      if (!plate) return;
      const layer = layers[i];
      plate.position.set(layer * (.14 + opening * .16) * (1 - closing), layer * opening * .15, layer * (.15 + opening * .31));
      plate.rotation.set(layer * opening * -.063, layer * opening * .065, layer * opening * .035);
    });
    model.data.emissiveIntensity = .45 + opening * .8;
    model.contact.emissiveIntensity = .32 + closing * .53;
    if (!started.current) {
      started.current = true;
      queueMicrotask(onReady);
    }
  });

  return (
    <>
      <ambientLight intensity={.44} color="#E4E8DE" />
      <directionalLight position={[-3, 5, 7]} color="#F7F3E5" intensity={2.45} />
      <directionalLight position={[5, 1, -5]} color="#F2E8D5" intensity={3.2} />
      <Environment resolution={128} frames={1}>
        <Lightformer position={[-4, 5, 5]} scale={[8, 2, 1]} intensity={4.5} color="#F9F1DD" form="rect" target={[0, 0, 0]} />
        <Lightformer position={[5, 2, -3]} scale={[6, 1.1, 1]} intensity={5} color="#EFECE2" form="rect" target={[0, 0, 0]} />
        <Lightformer position={[0, -4, 4]} scale={[7, 1, 1]} intensity={2} color="#D2DCD5" form="rect" target={[0, 0, 0]} />
      </Environment>
      <group ref={assembly}>
        {[0, 1].map(side => (
          <group key={side} ref={element => { frames.current[side] = element; }}>
            <mesh geometry={model.frame} material={[model.graphite, model.edge]} position={[0, 0, .12]} />
            <mesh geometry={model.frame} material={[model.ledger, model.edge]} position={[0, 0, -.33]} scale={[.985, .985, .57]} />
            <lineSegments geometry={model.frameEngraving} material={model.etched} position={[0, 0, .418]} />
            <mesh geometry={model.rail} material={model.data} position={[0, 0, .40]} />
            <mesh position={[.45, -.54, .427]} material={model.contact}><boxGeometry args={[.124, .043, .027]} /></mesh>
          </group>
        ))}
        {layers.map((layer, index) => (
          <group key={layer} ref={element => { plates.current[index] = element; }}>
            <mesh geometry={model.plate} material={[index % 2 ? model.graphite : model.ledger, model.edge]} />
            <lineSegments geometry={model.plateEngraving} material={model.etched} position={[0, 0, .098]} />
          </group>
        ))}
      </group>
    </>
  );
}

export default function ReconciliationScene({ motion, onReady, onLost }) {
  return (
    <div className="landing-scene-canvas" aria-hidden="true">
      <Canvas frameloop="demand" dpr={[1, 1.55]}
        camera={{ fov: 35, near: .1, far: 40, position: [3.05, 2.54, 9.9] }}
        gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}>
        <Artwork motion={motion} onReady={onReady} onLost={onLost} />
      </Canvas>
    </div>
  );
}
