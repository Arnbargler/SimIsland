import * as THREE from 'three';
import type { Point, World } from './world.js';

const mint = '#63f6c0';
const orange = '#ffae57';

export function createScene(host: HTMLElement, world: World, move: (point: Point | null) => void) {
  const { bounds: b, obstacle: o, radius } = world;
  const w = b.maxX - b.minX, d = b.maxZ - b.minZ;
  const bw = o.maxX - o.minX, bd = o.maxZ - o.minZ;
  const bx = o.minX + bw / 2, bz = o.minZ + bd / 2;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', 'Click open ground to move shape 01');
  host.replaceChildren(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 150);
  camera.position.set(5, 47, 32);
  camera.lookAt(0, 0, 0);
  const sun = new THREE.DirectionalLight(0xfffaf0, 2.25);
  sun.position.set(-7, 12, 4);
  scene.add(sun, new THREE.HemisphereLight(0xe0f6ff, 0x8faab8, 1.55));

  function block(x: number, z: number, width: number, height: number, depth: number,
                 top: number, color: string) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth),
      new THREE.MeshStandardMaterial({ color }));
    mesh.position.set(x, top - height / 2, z);
    scene.add(mesh);
    return mesh;
  }

  // Draw static markings once, keeping the number of render objects small.
  function surface(x: number, z: number, width: number, depth: number, y: number) {
    const image = document.createElement('canvas');
    image.width = width * 64;
    image.height = depth * 64;
    const ctx = image.getContext('2d')!;
    ctx.scale(64, 64);
    ctx.translate(width / 2 - x, depth / 2 - z);
    const texture = new THREE.CanvasTexture(image);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, depth),
      new THREE.MeshBasicMaterial({ map: texture }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return { ctx, texture };
  }

  block(0, 0, w, .52, d, -.09, '#162936');
  block(0, 0, w, .09, d, 0, '#436077');
  const { ctx, texture } = surface(0, 0, w, d, .01);
  const blocker = block(bx, bz, bw, 1.65, bd, 1.65, '#546577');
  const top = surface(bx, bz, bw, bd, 1.66).ctx;
  top.fillStyle = '#8293a3';
  top.fillRect(o.minX, o.minZ, bw, bd);
  top.strokeStyle = '#b1c2ce';
  top.lineWidth = .05;
  top.strokeRect(o.minX + .03, o.minZ + .03, bw - .06, bd - .06);
  top.strokeStyle = '#627689';
  top.lineWidth = .14;
  for (let i = -2; i <= 2; i++) {
    const x = bx + i * .39;
    top.beginPath();
    top.moveTo(x - .22, bz + .38);
    top.lineTo(x + .22, bz - .38);
    top.stroke();
  }

  function drawPath(points: Point[]) {
    ctx.fillStyle = '#253c49';
    ctx.fillRect(b.minX, b.minZ, w, d);
    ctx.lineWidth = .027;
    for (let x = b.minX; x < b.maxX; x++) {
      ctx.strokeStyle = x % 5 ? '#364f5b' : '#46616e';
      ctx.beginPath(); ctx.moveTo(x, b.minZ); ctx.lineTo(x, b.maxZ); ctx.stroke();
    }
    for (let z = b.minZ; z < b.maxZ; z++) {
      ctx.strokeStyle = z % 5 ? '#364f5b' : '#46616e';
      ctx.beginPath(); ctx.moveTo(b.minX, z); ctx.lineTo(b.maxX, z); ctx.stroke();
    }
    ctx.lineWidth = .09;
    ctx.strokeStyle = '#6b8593';
    ctx.strokeRect(b.minX, b.minZ, w, d);
    ctx.strokeStyle = '#a1bdc8';
    for (const x of [b.minX, b.maxX]) for (const z of [b.minZ, b.maxZ]) {
      ctx.beginPath();
      ctx.moveTo(x - Math.sign(x), z);
      ctx.lineTo(x, z); ctx.lineTo(x, z - Math.sign(z)); ctx.stroke();
    }
    ctx.fillStyle = '#10243288';
    ctx.beginPath();
    ctx.moveTo(o.minX, o.maxZ);
    ctx.lineTo(o.minX, o.minZ);
    ctx.lineTo(o.minX + 1.15, o.minZ - .65);
    ctx.lineTo(o.maxX + 1.15, o.minZ - .65);
    ctx.lineTo(o.maxX + 1.15, o.maxZ - .65);
    ctx.lineTo(o.maxX, o.maxZ);
    ctx.fill();

    ctx.strokeStyle = mint;
    ctx.lineWidth = .115;
    ctx.setLineDash([.33, .23]);
    ctx.beginPath();
    for (const { x, z } of points) ctx.lineTo(x, z);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const { x, z } of points.slice(0, -1)) {
      ctx.beginPath();
      ctx.arc(x, z, .17, 0, 2 * Math.PI);
      ctx.fillStyle = mint;
      ctx.fill();
    }
    const goal = points.at(-1)!;
    ctx.strokeStyle = orange;
    ctx.lineWidth = .075;
    ctx.fillStyle = '#ffad5526';
    ctx.beginPath();
    ctx.arc(goal.x, goal.z, .78, 0, 2 * Math.PI);
    ctx.fill(); ctx.stroke();
    flag.position.set(goal.x, 0, goal.z);
    texture.needsUpdate = true;
  }

  const flag = new THREE.Group();
  const amber = new THREE.MeshBasicMaterial({ color: orange, side: THREE.DoubleSide });
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(.045, .045, 1.85), amber);
  pole.position.y = .94;
  const pennant = new THREE.BufferGeometry();
  pennant.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 1.87, 0, 1.18, 1.45, 0, 0, 1, 0,
  ], 3));
  flag.add(pole, new THREE.Mesh(pennant, amber));
  scene.add(flag);

  const shape = new THREE.Group();
  const ball = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 24),
    new THREE.MeshStandardMaterial({ color: '#42ecac', roughness: .38, emissive: '#0f523e' }));
  ball.position.y = radius;
  const ring = new THREE.Mesh(new THREE.RingGeometry(.78, .86, 48),
    new THREE.MeshBasicMaterial({ color: mint }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = .035;
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(.75, 40),
    new THREE.MeshBasicMaterial({ color: '#101e2a', transparent: true, opacity: .65 }));
  shadow.position.set(.13, .025, -.07);
  shadow.rotation.x = -Math.PI / 2;
  shape.add(ball, ring, shadow);
  scene.add(shape);

  const resize = new ResizeObserver(() => {
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    const scale = Math.max((w + 6) / width, (d + 3) / height) / 2;
    camera.left = -scale * width;
    camera.right = scale * width;
    camera.top = scale * height;
    camera.bottom = -scale * height;
    camera.updateProjectionMatrix();
  });
  resize.observe(host);

  const ray = new THREE.Raycaster();
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), -.01);
  canvas.addEventListener('click', event => {
    const rect = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(
      (event.clientX - rect.left) * 2 / rect.width - 1,
      1 - (event.clientY - rect.top) * 2 / rect.height,
    ), camera);
    // The raised block hides a strip of ground behind it. A click on its
    // visible top or side should be rejected just like a click at its centre.
    if (ray.intersectObject(blocker).length) {
      move(null);
      return;
    }
    const point = ray.ray.intersectPlane(floor, new THREE.Vector3());
    if (point) move({ x: Math.round(point.x * 100) / 100, z: Math.round(point.z * 100) / 100 });
  });

  return {
    drawPath,
    render(position: Point) {
      shape.position.set(position.x, 0, position.z);
      renderer.render(scene, camera);
    },
    dispose() {
      resize.disconnect();
      scene.traverse(object => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          object.material.map?.dispose();
          object.material.dispose();
        }
      });
      renderer.dispose();
      canvas.remove();
    },
  };
}
