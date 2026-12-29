import * as THREE from 'three';
import { districtBounds, districtMargin, lotGeometry, roadGeometry, type IslandMap } from './map.js';
import type { Point, Rect } from './world.js';

export interface MapView {
  bounds: Rect;
  walls: Rect[];
  radius: number;
  map?: IslandMap;
}

// Batch the static map into one mesh plus a shared lot-label atlas. Metre-scale
// markings stay crisp up close without a kilometre-wide high resolution texture.
function drawDistrict(scene: THREE.Scene, map: IslandMap) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const tint = new THREE.Color();
  function fill(rect: Rect, color: number, height = .005, front = height) {
    const { minX: l, maxX: r, minZ: t, maxZ: b } = rect;
    const i = positions.length / 3;
    positions.push(l, height, t, l, front, b, r, front, b, r, height, t);
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
    tint.setHex(color);
    for (let k = 0; k < 4; k++) colors.push(tint.r, tint.g, tint.b);
  }
  function inset(rect: Rect, amount: number): Rect {
    return { minX: rect.minX + amount, maxX: rect.maxX - amount,
      minZ: rect.minZ + amount, maxZ: rect.maxZ - amount };
  }

  const roads = new Map(map.roads.map(road => [road.id, road]));
  for (const road of map.roads) {
    const { surface, sidewalks, barriers, stripes } = roadGeometry(road);
    // Work in along-street and across-street coordinates for either axis.
    const horizontal = road.axis === 'x';
    const start = (box: Rect) => horizontal ? box.minX : box.minZ;
    const end = (box: Rect) => horizontal ? box.maxX : box.maxZ;
    const near = (box: Rect) => horizontal ? box.minZ : box.minX;
    const far = (box: Rect) => horizontal ? box.maxZ : box.maxX;
    function stripe(a: number, b: number, c: number, d: number, color: number) {
      fill(horizontal ? { minX: a, maxX: b, minZ: c, maxZ: d }
        : { minX: c, maxX: d, minZ: a, maxZ: b }, color);
    }
    for (const path of sidewalks) {
      fill(path, 0x70858d);
      for (let u = start(path) + 4; u < end(path); u += 4) {
        stripe(u - .06, u + .06, near(path), far(path), 0x566e77);
      }
    }
    fill(surface, 0x152531);
    const mid = (near(surface) + far(surface)) / 2;
    for (const span of barriers) {
      const a = start(span), b = end(span);
      stripe(a, b, near(span), near(span) + .2, 0xb0bfc2);
      stripe(a, b, far(span) - .2, far(span), 0xb0bfc2);
      for (let u = a + 1; u + 3 <= b; u += 6) stripe(u, u + 3, mid - .13, mid + .13, 0xedc177);
    }
    for (const band of stripes) fill(band, 0xd7e5e5);
  }

  const atlas = document.createElement('canvas');
  const cols = 8, rows = Math.max(1, Math.ceil(map.lots.length / cols));
  atlas.width = cols * 192;
  atlas.height = rows * 64;
  const ink = atlas.getContext('2d')!;
  ink.font = 'bold 36px monospace';
  ink.fillStyle = '#bdd1d7';
  ink.textAlign = 'center';
  ink.textBaseline = 'middle';
  const labels: number[] = [], uv: number[] = [];
  map.lots.forEach((lot, i) => {
    const road = roads.get(lot.road)!;
    const { footprint, pad, access } = lotGeometry(road, lot);
    fill(footprint, 0x548984);
    fill(inset(footprint, .16), 0x214d4b);
    const path = { ...footprint };
    if (road.axis === 'x') {
      path.minX = access.x - 1.5;
      path.maxX = access.x + 1.5;
      if (lot.side > 0) path.maxZ = pad.minZ;
      else path.minZ = pad.maxZ;
    } else {
      path.minZ = access.z - 1.5;
      path.maxZ = access.z + 1.5;
      if (lot.side > 0) path.maxX = pad.minX;
      else path.minX = pad.maxX;
    }
    fill(path, 0x70858d);
    // Orthographic view from +Z. Only the front and top faces can be seen.
    fill({ ...pad, minZ: pad.maxZ }, 0x192e36, .65, .005);
    fill(pad, 0x7293a1, .65);
    fill(inset(pad, .25), 0x456373, .65);
    const col = i % cols, row = Math.floor(i / cols);
    ink.fillText('LOT ' + String(lot.id).padStart(2, '0'), col * 192 + 96, row * 64 + 32, 178);
    const x = (pad.minX + pad.maxX) / 2, z = (pad.minZ + pad.maxZ) / 2;
    const w = Math.min(8, (pad.maxX - pad.minX) * .43, pad.maxZ - pad.minZ), h = w / 2.7;
    const l = col / cols, r = (col + 1) / cols, t = 1 - row / rows, b = 1 - (row + 1) / rows;
    labels.push(x - w, .66, z - h, x - w, .66, z + h, x + w, .66, z + h,
                x - w, .66, z - h, x + w, .66, z + h, x + w, .66, z - h);
    uv.push(l, t, l, b, r, b, l, t, r, b, r, t);
  });
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  mesh.setIndex(indices);
  // Paint coplanar markings in order. At kilometre scale, even a tiny depth
  // rounding difference can otherwise hide the whole crossing at some zooms.
  const plan = new THREE.Mesh(mesh, new THREE.MeshBasicMaterial({
    vertexColors: true, depthWrite: false, depthTest: false,
  }));
  plan.renderOrder = -1;
  scene.add(plan);
  if (!labels.length) return;
  const texture = new THREE.CanvasTexture(atlas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const text = new THREE.BufferGeometry();
  text.setAttribute('position', new THREE.Float32BufferAttribute(labels, 3));
  text.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  scene.add(new THREE.Mesh(text, new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false })));
  return texture;
}

export function createScene(host: HTMLElement, world: MapView, count: number,
                            select: (id: number) => void, move: (point: Point | null) => void) {
  const { bounds: b, radius: r, walls, map } = world;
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
  for (let i = 0; i <= Math.max(width, depth); i += map ? 10 : 1) {
    ctx.strokeStyle = map ? (i % 50 === 0 ? '#3b5866' : '#2d4754')
      : i % 10 === 0 ? '#45616d' : i % 5 === 0 ? '#354e5d' : '#293f4d';
    ctx.lineWidth = map ? .4 : i % 5 === 0 ? .105 : .065;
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
  base.renderOrder = -3;
  scene.add(base);
  const clearance = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#ff8a78', transparent: true, opacity: .55 }), walls.length);
  scene.add(clearance);
  walls.forEach((wall, i) => {
    const x = (wall.minX + wall.maxX) / 2, z = (wall.minZ + wall.maxZ) / 2;
    const w = wall.maxX - wall.minX, d = wall.maxZ - wall.minZ;
    clearance.setMatrixAt(i, new THREE.Matrix4().makeScale(w + 2 * r, 1, d + 2 * r).setPosition(x, .025, z));
    // Road exclusion zones share the collision overlay, never the wall mesh.
    if (map) return;
    ctx.fillStyle = '#a3b6c3';
    ctx.fillRect(wall.minX - .25, wall.minZ, w + .5, d);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, 1.1, d),
      new THREE.MeshLambertMaterial({ color: '#ced9df' }));
    mesh.position.set(x, .55, z);
    scene.add(mesh);
  });
  const texture = new THREE.CanvasTexture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, depth),
    new THREE.MeshBasicMaterial({ map: texture }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cx, 0, cz);
  floor.renderOrder = -2;
  scene.add(floor);
  const atlas = map && drawDistrict(scene, map);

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
  const dashCapacity = map ? 2048 : 512;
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
  const district = map && districtBounds(map);
  const scale = document.createElement('div');
  if (map) {
    scale.style.cssText = 'position:absolute;left:15px;bottom:6px;pointer-events:none;text-align:center;' +
      'color:#d7e5ed;font:12px var(--mono);text-shadow:0 1px 3px #08161d;border-bottom:2px solid;' +
      'padding:3px 0;background:#0a1c28a8';
    host.append(scale);
  }
  let px = 1, zoom = 1, x = cx, z = cz, fitDistrict = Boolean(district);
  function updateCamera() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    const full = Math.max(width / w, depth * tilt / h) * 1.06;
    if (district && fitDistrict) {
      x = (district.minX + district.maxX) / 2;
      z = (district.minZ + district.maxZ) / 2;
      const size = Math.max((district.maxX - district.minX + 2 * districtMargin) / w,
        (district.maxZ - district.minZ + 2 * districtMargin) * tilt / h);
      zoom = Math.max(1, full / size);
    }
    px = full / zoom;
    if (map) {
      // Largest round distance that fits a 110 px scale bar.
      const max = px * 110, unit = 10 ** Math.floor(Math.log10(max));
      const metres = unit * (max >= 5 * unit ? 5 : max >= 2 * unit ? 2 : 1);
      scale.textContent = metres + ' m';
      scale.style.width = metres / px + 'px';
    }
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
  function island() { fitDistrict = false; x = cx; z = cz; zoom = 1; updateCamera(); }
  function reset() {
    if (!district) return island();
    fitDistrict = true;
    updateCamera();
  }
  function focus(point: Point) {
    fitDistrict = false;
    x = point.x; z = point.z; zoom = Math.max(zoom, map ? 24 : 4); updateCamera();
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
    fitDistrict = false;
    zoom = THREE.MathUtils.clamp(zoom * Math.exp(-delta * .0016), 1, map ? 120 : 14);
    if (zoom === 1) return island();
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
    fitDistrict = false;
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
    let total = 0;
    for (let i = 0; i < route.length; i++) {
      total += Math.hypot(route[i].x - (i ? route[i - 1].x : sx), route[i].z - (i ? route[i - 1].z : sz));
    }
    const spacing = Math.max(px * 11, .9, total / Math.max(1, dashCapacity - route.length));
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
    reset, focus, island,
    overlays(nav: boolean, collision: boolean) { showPath = nav; showCollision = collision; },
    render(positions: Float32Array, blocked: Int16Array, selected: number, route: Point[]) {
      last = positions;
      radii.visible = showCollision;
      clearance.visible = showCollision && walls.length > 0;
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
      atlas?.dispose();
      renderer.dispose();
      scale.remove();
      canvas.remove();
    },
  };
}
