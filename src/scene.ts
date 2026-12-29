import * as THREE from 'three';
import type { Point, Rect } from './world.js';

export interface MapView {
  bounds: Rect;
  walls: Rect[];
  radius: number;
}

export function createScene(host: HTMLElement, world: MapView, count: number,
                            select: (id: number) => void, move: (point: Point | null) => void) {
  const { bounds: b, radius: r, walls } = world;
  const width = b.maxX - b.minX, depth = b.maxZ - b.minZ;
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  const canvas = renderer.domElement;
  canvas.style.touchAction = 'none';
  canvas.setAttribute('aria-label', 'Select a shape, click open ground to redirect, scroll to zoom or drag to pan');
  host.replaceChildren(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, width * 6);
  const light = new THREE.DirectionalLight(0xfffaf3, 2.15);
  light.position.set(-6, 12, 2);
  scene.add(light, new THREE.HemisphereLight(0xe3f7ff, 0x7d9cb1, 1.75));

  // One static grid texture. A contrasting strip makes subpixel walls visible
  // at full-map scale. The solid wall meshes use the exact physics bounds.
  const image = document.createElement('canvas');
  image.width = 2048;
  image.height = Math.round(2048 * depth / width);
  const ctx = image.getContext('2d')!;
  ctx.scale(image.width / width, image.height / depth);
  ctx.translate(-b.minX, -b.minZ);
  ctx.fillStyle = '#203745';
  ctx.fillRect(b.minX, b.minZ, width, depth);
  for (let i = 0; i <= Math.max(width, depth); i++) {
    ctx.strokeStyle = i % 10 === 0 ? '#45616d' : i % 5 === 0 ? '#354e5d' : '#293f4d';
    ctx.lineWidth = i % 5 === 0 ? .105 : .065;
    ctx.beginPath();
    ctx.moveTo(b.minX + i, b.minZ); ctx.lineTo(b.minX + i, b.maxZ);
    ctx.moveTo(b.minX, b.minZ + i); ctx.lineTo(b.maxX, b.minZ + i);
    ctx.stroke();
  }
  ctx.strokeStyle = '#79939f';
  ctx.lineWidth = .44;
  ctx.strokeRect(b.minX, b.minZ, width, depth);
  ctx.strokeStyle = '#bad1dc';
  for (const x of [b.minX, b.maxX]) for (const z of [b.minZ, b.maxZ]) {
    ctx.beginPath();
    ctx.moveTo(x + Math.sign(cx - x) * 4, z);
    ctx.lineTo(x, z);
    ctx.lineTo(x, z + Math.sign(cz - z) * 4);
    ctx.stroke();
  }
  const base = new THREE.Mesh(new THREE.BoxGeometry(width, 1.4, depth),
    new THREE.MeshLambertMaterial({ color: '#344d64' }));
  base.position.set(cx, -.71, cz);
  scene.add(base);
  const clearance = new THREE.Group();
  scene.add(clearance);
  for (const wall of walls) {
    const x = (wall.minX + wall.maxX) / 2, z = (wall.minZ + wall.maxZ) / 2;
    const w = wall.maxX - wall.minX, d = wall.maxZ - wall.minZ;
    ctx.fillStyle = '#a3b6c3';
    ctx.fillRect(wall.minX - .25, wall.minZ, w + .5, d);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, 1.1, d),
      new THREE.MeshLambertMaterial({ color: '#ced9df' }));
    mesh.position.set(x, .55, z);
    scene.add(mesh);
    const band = new THREE.Mesh(new THREE.PlaneGeometry(w + 2 * r, d + 2 * r),
      new THREE.MeshBasicMaterial({ color: '#ff8a78', transparent: true, opacity: .55 }));
    band.rotation.x = -Math.PI / 2;
    band.position.set(x, .025, z);
    clearance.add(band);
  }
  const texture = new THREE.CanvasTexture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, depth),
    new THREE.MeshBasicMaterial({ map: texture }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cx, 0, cz);
  scene.add(floor);

  // Dynamic instances can cross the whole map, so do not cull against an
  // out-of-date bounding sphere. Reuse the same buffers and scratch matrix.
  function instances(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number) {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(mesh);
    return mesh;
  }

  const mat = new THREE.Matrix4();
  const bodies = instances(new THREE.SphereGeometry(r, 12, 8),
    new THREE.MeshLambertMaterial(), count);
  const shadows = instances(new THREE.CircleGeometry(r * 1.18, 14).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#12232f' }), count);
  const radii = instances(new THREE.RingGeometry(r * .84, r, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ depthTest: false, transparent: true }), count);
  radii.renderOrder = 2;
  const palette = ['#60e7bd', '#70cfeb', '#51cfca', '#8abdf5', '#81e9d6'].map(c => new THREE.Color(c));
  const amber = new THREE.Color('#ffb54f'), coral = new THREE.Color('#ff6a61');
  const pale = new THREE.Color('#d7f2ff');
  let showPath = true, showCollision = false;
  const dashCapacity = 512;
  const dashes = instances(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: amber, depthTest: false, transparent: true }), dashCapacity);
  dashes.renderOrder = 1;

  function marker(color: string) {
    const group = new THREE.Group();
    for (const [inner, outer, tone] of [[.69, 1.06, '#101f29'], [.8, 1, color]] as const) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 40),
        new THREE.MeshBasicMaterial({ color: tone, transparent: true, depthTest: false }));
      ring.renderOrder = inner < .75 ? 3 : 4;
      ring.rotation.x = -Math.PI / 2;
      group.add(ring);
    }
    scene.add(group);
    return group;
  }
  const active = marker('#ffbf5e'), blocker = marker('#ff6659'), goal = marker('#ffbf5e');
  const flag = new THREE.BufferGeometry();
  flag.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0, .13, 0, 0, 0, 3.4, 0,
    .13, 0, 0, .13, 3.4, 0, 0, 3.4, 0,
    0, 3.4, 0, 1.6, 2.8, 0, 0, 2.2, 0,
  ], 3));
  const pennant = new THREE.Mesh(flag, new THREE.MeshBasicMaterial({
    color: amber, side: THREE.DoubleSide, depthTest: false, transparent: true,
  }));
  pennant.renderOrder = 5;
  goal.add(pennant);

  // Camera always faces along -Z from twice as high as it is far back.
  // Its orthographic projection gives a direct ground-space pointer mapping.
  const tilt = 2 / Math.sqrt(5);
  let px = 1, zoom = 1, x = cx, z = cz;
  function updateCamera() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    px = Math.max(width / w, depth * tilt / h) * 1.06 / zoom;
    x = THREE.MathUtils.clamp(x, b.minX, b.maxX);
    z = THREE.MathUtils.clamp(z, b.minZ, b.maxZ);
    camera.left = -w * px / 2;
    camera.right = -camera.left;
    camera.top = h * px / 2;
    camera.bottom = -camera.top;
    camera.position.set(x, width * 2, z + width);
    camera.lookAt(x, 0, z);
    camera.updateProjectionMatrix();
  }
  function reset() { x = cx; z = cz; zoom = 1; updateCamera(); }
  function focus(point: Point) {
    x = point.x; z = point.z; zoom = Math.max(zoom, 4); updateCamera();
  }
  const resize = new ResizeObserver(() => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(host.clientWidth, host.clientHeight, false);
    updateCamera();
  });
  resize.observe(host);

  let last: Float32Array | undefined;
  function ground(event: MouseEvent): Point {
    const rect = canvas.getBoundingClientRect();
    return {
      x: x + (event.clientX - rect.left - rect.width / 2) * px,
      z: z + (event.clientY - rect.top - rect.height / 2) * px / tilt,
    };
  }
  function pick(point: Point) {
    if (!last) return 0;
    let best = Math.max(r, px * 5) ** 2, id = 0;
    for (let i = 0; i < count; i++) {
      const dx = point.x - last[2 * i], dz = (point.z - last[2 * i + 1] + r / 2) * tilt;
      const distance = dx * dx + dz * dz;
      if (distance < best) { best = distance; id = i + 1; }
    }
    return id;
  }
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const before = ground(event);
    const delta = event.deltaY * (event.deltaMode === 0 ? 1 : 16);
    zoom = THREE.MathUtils.clamp(zoom * Math.exp(-delta * .0016), 1, 14);
    if (zoom === 1) return reset();
    updateCamera();
    const after = ground(event);
    x += before.x - after.x; z += before.z - after.z;
    updateCamera();
  }, { passive: false });

  let pointer = -1, drag = false, startX = 0, startY = 0, originX = 0, originZ = 0, picked = 0;
  canvas.addEventListener('pointerdown', event => {
    if (pointer !== -1 || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    drag = false;
    startX = event.clientX; startY = event.clientY;
    originX = x; originZ = z;
    picked = event.shiftKey ? 0 : pick(ground(event));
  });
  canvas.addEventListener('pointermove', event => {
    if (pointer !== event.pointerId) return;
    const dx = event.clientX - startX, dy = event.clientY - startY;
    if (!drag && dx * dx + dy * dy < 16) return;
    drag = true;
    canvas.style.cursor = 'grabbing';
    x = originX - dx * px; z = originZ - dy * px / tilt;
    updateCamera();
  });
  canvas.addEventListener('lostpointercapture', () => { pointer = -1; canvas.style.cursor = ''; });
  canvas.addEventListener('pointerup', event => {
    if (pointer !== event.pointerId || drag) return;
    if (picked) return select(picked);
    const p = ground(event);
    if (p.x < b.minX || p.x > b.maxX || p.z < b.minZ || p.z > b.maxZ) return move(null);
    move({ x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100 });
  });
  canvas.addEventListener('dblclick', event => {
    const id = pick(ground(event));
    if (id && last) focus({ x: last[2 * id - 2], z: last[2 * id - 1] });
  });

  function path(sx: number, sz: number, route: Point[]) {
    goal.visible = dashes.visible = showPath && route.length > 0;
    if (!goal.visible) return;
    const end = route[route.length - 1];
    goal.position.set(end.x, .05, end.z);
    goal.scale.setScalar(Math.max(r, px * 6));
    const spacing = Math.max(px * 11, .9);
    let n = 0;
    for (let i = 0; i < route.length; i++) {
      const dest = route[i], dx = dest.x - sx, dz = dest.z - sz;
      const length = Math.hypot(dx, dz);
      const steps = Math.ceil(length / spacing);
      if (!steps) continue;
      // Each dash spans 60% of one step, rotated in the XZ plane.
      for (let j = 0; j < steps && n < dashCapacity; j++) {
        const t = (j + .5) / steps, thickness = Math.max(.12, px * 2) / length;
        mat.set(dx * .6 / steps, 0, -dz * thickness, sx + t * dx,
                0, 1, 0, .05,
                dz * .6 / steps, 0, dx * thickness, sz + t * dz,
                0, 0, 0, 1);
        dashes.setMatrixAt(n++, mat);
      }
      sx = dest.x; sz = dest.z;
    }
    dashes.count = n;
    dashes.instanceMatrix.needsUpdate = true;
  }

  return {
    reset, focus,
    overlays(nav: boolean, collision: boolean) { showPath = nav; showCollision = collision; },
    render(positions: Float32Array, blocked: Int16Array, selected: number, route: Point[]) {
      last = positions;
      radii.visible = clearance.visible = showCollision;
      for (let i = 0; i < count; i++) {
        const sx = positions[i * 2], sz = positions[i * 2 + 1];
        const color = showCollision && blocked[i] ? coral : palette[i % palette.length];
        bodies.setMatrixAt(i, mat.makeTranslation(sx, r, sz));
        bodies.setColorAt(i, i === selected - 1 ? amber : color);
        shadows.setMatrixAt(i, mat.makeTranslation(sx + r * .21, .022, sz - r * .1));
        if (showCollision) {
          radii.setMatrixAt(i, mat.makeTranslation(sx, .03, sz));
          radii.setColorAt(i, blocked[i] ? coral : pale);
        }
      }
      bodies.instanceMatrix.needsUpdate = shadows.instanceMatrix.needsUpdate = true;
      bodies.instanceColor!.needsUpdate = true;
      if (showCollision) radii.instanceMatrix.needsUpdate = radii.instanceColor!.needsUpdate = true;
      const sx = positions[2 * selected - 2], sz = positions[2 * selected - 1];
      const size = Math.max(r * 1.8, px * 10);
      active.position.set(sx, r, sz);
      active.scale.setScalar(size);
      const other = blocked[selected - 1];
      blocker.visible = showCollision && other > 0;
      if (blocker.visible) {
        blocker.position.set(positions[other * 2 - 2], r, positions[other * 2 - 1]);
        blocker.scale.setScalar(size * .85);
      }
      path(sx, sz, route);
      renderer.render(scene, camera);
    },
    dispose() {
      resize.disconnect();
      scene.traverse(obj => {
        if (obj instanceof THREE.InstancedMesh) obj.dispose();
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          obj.material.dispose();
        }
      });
      texture.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}
