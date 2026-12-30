import { controlMarkers, type ControlKind } from './controls.js';
import { paintControl } from './controlView.js';
import type { SignalHead, SignalColor } from './protocol.js';
import { busLayouts, busNetwork } from './busLayout.js';
import { parkingLayouts } from './parkingLayout.js';
import { addTurnarounds } from './turnaround.js';
import * as THREE from 'three';
import { districtBounds, districtMargin, lotGeometry, type IslandMap } from './map.js';
import { insetLot } from './lots.js';
import { corners, expanded } from './geometry.js';
import { compileNetwork } from './network.js';
import { RIDING, VISITING } from './poses.js';
import { liveries, vehicleLayer } from './vehicleView.js';
import type { Point, Rect } from './world.js';

export interface MapView {
  bounds: Rect;
  walls: Rect[];
  radius: number;
  map?: IslandMap;
  vehicles?: number[];
}

function appendFace(points: Point[], y: number, positions: number[], indices: number[]) {
  const offset = positions.length / 3;
  for (const p of points) positions.push(p.x, y, p.z);
  // Kerb edges on access paths can be concave. Triangulate once at map load.
  if (points.length > 4) {
    const vertices = points.map(p => new THREE.Vector2(p.x, p.z));
    for (const face of THREE.ShapeUtils.triangulateShape(vertices, [])) {
      indices.push(offset + face[0], offset + face[1], offset + face[2]);
    }
  } else {
    indices.push(offset, offset + 1, offset + 2);
    if (points.length === 4) indices.push(offset, offset + 2, offset + 3);
  }
}

// Batch the static map into one mesh plus a shared lot-label atlas. Metre-scale
// markings stay crisp up close without a kilometre-wide high resolution texture.
function drawDistrict(scene: THREE.Scene, map: IslandMap, network: ReturnType<typeof compileNetwork>, parking: boolean) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const tint = new THREE.Color();
  function fill(rect: Rect, color: number) {
    const points = corners(rect);
    appendFace(points, .005, positions, indices);
    tint.setHex(color);
    for (let k = 0; k < points.length; k++) colors.push(tint.r, tint.g, tint.b);
  }
  const roads = new Map(map.roads.map(road => [road.id, road]));
  busNetwork(map,network);
  for (const path of network.sidewalks) fill(path, 0x70858d);
  for (const surface of network.surfaces) fill(surface, 0x152531);
  for (const kerb of network.kerbs) fill(kerb, 0xb0bfc2);
  for (const dash of network.dashes) fill(dash, 0xedc177);
  for (const dash of network.laneDashes) fill(dash, 0xd7dfdf);
  for (const line of network.stopLines) fill(line, 0xf8f4d9);
  for (const crossing of network.crossings) {
    for (const band of crossing.stripes) fill(band, 0xd7e5e5);
  }

  // The simulation uses this same layout for entrances and collision
  // walls. Share each local bay number across all lots in the text atlas.
  for(const site of busLayouts(map)){fill(site.shelter,0x3e7779);for(const bench of site.benches)fill(bench,0xd2b88c);}
  const layouts = parking ? parkingLayouts(map) : undefined;
  const badges = new Map<number, number>();
  if (layouts) for (const site of layouts.values()) for (const { id } of site.bays) {
    if (!badges.has(id)) badges.set(id, map.lots.length + badges.size);
  }
  const atlas = document.createElement('canvas');
  const stops=busLayouts(map);
  const count = map.lots.length + badges.size+stops.length;
  const cols = Math.max(8, Math.ceil(count / 64)), rows = Math.max(1, Math.ceil(count / cols));
  atlas.width = cols * 192;
  atlas.height = rows * 64;
  const ink = atlas.getContext('2d')!;
  ink.font = 'bold 36px monospace';
  ink.fillStyle = '#bdd1d7';
  ink.textAlign = 'center';
  ink.textBaseline = 'middle';
  const labels: number[] = [], uv: number[] = [];
  function label(i: number, pad: Rect, maxWidth = 12) {
    const col = i % cols, row = Math.floor(i / cols);
    const x = (pad.minX + pad.maxX) / 2, z = (pad.minZ + pad.maxZ) / 2;
    // Keep the horizontal label within a rotated pad's inscribed circle.
    const ring = pad.outline;
    const w = ring ? Math.min(maxWidth, ...[1, 3].map(i =>
      .45 * Math.hypot(ring[i].x - ring[0].x, ring[i].z - ring[0].z))) :
      Math.min(maxWidth, (pad.maxX - pad.minX) * .55, pad.maxZ - pad.minZ);
    const h = w / 3;
    const l = col / cols, r = (col + 1) / cols, t = 1 - row / rows, b = 1 - (row + 1) / rows;
    // Keep the ink below every walker, including visitors inside the pad.
    labels.push(x - w, .015, z - h, x - w, .015, z + h, x + w, .015, z + h,
                x - w, .015, z - h, x + w, .015, z + h, x + w, .015, z - h);
    uv.push(l, t, l, b, r, b, l, t, r, b, r, t);
  }

  map.lots.forEach((lot, i) => {
    const road = roads.get(lot.road)!;
    const site = layouts?.get(lot.id);
    const { footprint, pad, threshold, walk, drive } = site?.frontage ?? lotGeometry(road, lot);
    fill(footprint, 0x548984);
    fill(insetLot(footprint, .16), 0x214d4b);
    if (site) {
      // A lighter apron shows where pedestrians and drivers share the
      // sidewalk. Numbering matches the inspector, including angled bays.
      for (const area of site.pavement) fill(area, area === drive ? 0x526d7b : 0x304350);
      for (const { area, id } of site.bays) {
        fill(area, 0xb2cdd5);
        fill(insetLot(area, .1), 0x1b3445);
        label(badges.get(id)!, area, 1.75);
      }
    } else if (drive) fill(drive, 0x49616b);
    fill(walk, 0x70858d);
    fill(pad, 0x7293a1);
    fill(insetLot(pad, .25), 0x456373);
    fill(threshold, 0xb2fce0);
    ink.fillText('LOT ' + String(lot.id).padStart(2, '0'), i % cols * 192 + 96, Math.floor(i / cols) * 64 + 32, 178);
    label(i, pad);
  });
  ink.font = 'bold 48px monospace';
  ink.fillStyle = '#89d6e9';
  for (const [id, i] of badges) ink.fillText('P' + id, i % cols * 192 + 96, Math.floor(i / cols) * 64 + 32, 178);

  for(const [k,site] of stops.entries()){
    const i=map.lots.length+badges.size+k;
    ink.fillText('B'+site.stop.id,i%cols*192+96,Math.floor(i/cols)*64+32,178);
    label(i,site.shelter,2);
  }
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  mesh.setIndex(indices);
  // Paint coplanar markings in order. At kilometre scale, even a tiny depth
  // rounding difference can otherwise hide the whole crossing at some zooms.
  const plan = new THREE.Mesh(mesh, new THREE.MeshBasicMaterial({
    side: THREE.DoubleSide, vertexColors: true, depthWrite: false, depthTest: false,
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
                            select: (id: number) => void, move?: (point: Point | null) => void,
                            followingChanged?: (following: boolean) => void, parking = false) {
  const { bounds: b, walls, map, vehicles } = world;
  // Vehicle IDs come first on the wire. The remaining IDs are circular
  // pedestrians and must retain their physical radius in a mixed run.
  const drivers = vehicles?.length ?? 0, walkers = count - drivers;
  const r = walkers ? world.radius : 1;
  const width = b.maxX - b.minX, depth = b.maxZ - b.minZ;
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  const canvas = renderer.domElement;
  canvas.style.touchAction = 'none';
  canvas.setAttribute('aria-label', drivers && move ?
    'Select a driver and click a road or lot to redirect. Shift-click to target through traffic.' : drivers ? (walkers
    ? 'Select a vehicle or pedestrian to follow, scroll to zoom or drag to detach'
    : 'Select a vehicle to follow, scroll to zoom or drag to detach') : move ?
    'Select a shape, click open ground to redirect, scroll to zoom or drag to pan' :
    'Select a pedestrian to inspect their route, scroll to zoom or drag to pan');
  host.replaceChildren(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, width * 6);
  // A true plan view keeps both axes at the same scale. Y is used only
  // to order flat layers. Project pointer positions straight onto X/Z.
  camera.up.set(0, 0, -1);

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
  const positions: number[] = [], indices: number[] = [];
  for (const wall of walls) {
    appendFace(expanded(wall, r), .025, positions, indices);
    if (map) continue;
    // Give the thin divider in the passage test at least one texel.
    ctx.fillStyle = '#ced9df';
    ctx.fillRect(wall.minX - .05, wall.minZ, wall.maxX - wall.minX + .1, wall.maxZ - wall.minZ);
  }
  const overlay = new THREE.BufferGeometry();
  overlay.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  overlay.setIndex(indices);
  const clearance = new THREE.Mesh(overlay, new THREE.MeshBasicMaterial({
    color: '#ff8a78', side: THREE.DoubleSide, transparent: true, opacity: .55, depthFunc: THREE.LessDepth,
  }));
  scene.add(clearance);
  const texture = new THREE.CanvasTexture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, depth),
    new THREE.MeshBasicMaterial({ map: texture }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cx, 0, cz);
  floor.renderOrder = -2;
  scene.add(floor);
  const network = map && compileNetwork(map.roads);
  if (map && network && drivers && move) addTurnarounds(map, network);
  const atlas = map && network && drawDistrict(scene, map, network, parking);
  const junctions = network?.nodes.filter(n => n.arms >= 3).sort((a, b) => b.arms - a.arms) ?? [];
  let nextJunction = 0;
  const fleet = vehicles && vehicleLayer(scene, vehicles);
  const markerMaterials=new Map<string,THREE.MeshBasicMaterial>();
  const controlGeometry=new THREE.PlaneGeometry(2,2).rotateX(-Math.PI/2);
  function controlMaterial(kind:ControlKind,color?:SignalColor,vehicleColor?:SignalColor){
    const key=[kind,color,vehicleColor].join(':');
    if(!markerMaterials.has(key)){
      const image=document.createElement('canvas');image.width=image.height=128;
      const ctx=image.getContext('2d')!;ctx.translate(64,64);ctx.scale(60,60);
      paintControl(ctx,kind,color,vehicleColor);
      const map=new THREE.CanvasTexture(image);map.colorSpace=THREE.SRGBColorSpace;
      markerMaterials.set(key,new THREE.MeshBasicMaterial({map,transparent:true,depthTest:false,depthWrite:false}));
    }
    return markerMaterials.get(key)!;
  }
  const controlMeshes=(map&&network?controlMarkers(map,network):[]).map(marker=>{
    const mesh=new THREE.Mesh(controlGeometry,controlMaterial(marker.kind));
    mesh.position.set(marker.x,.24,marker.z);mesh.renderOrder=6;scene.add(mesh);
    if(marker.line){
      const pos:number[]=[],idx:number[]=[];
      appendFace(corners(marker.line),.009,pos,idx);
      const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));geometry.setIndex(idx);
      scene.add(new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:'#f0e9d0',side:THREE.DoubleSide})));
    }
    return {marker,mesh};
  });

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
  const bodies = instances(new THREE.CircleGeometry(r, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial(), count);
  const outlines = instances(new THREE.CircleGeometry(r * 1.16, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#12232f' }), count);
  const radii = instances(new THREE.RingGeometry(r * .84, r, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ depthTest: false, transparent: true }), count);
  bodies.visible = outlines.visible = radii.visible = !fleet;
  radii.renderOrder = 2;
  const palette = ['#60e7bd', '#70cfeb', '#51cfca', '#8abdf5', '#81e9d6'].map(c => new THREE.Color(c));
  const pins = vehicles?.map(i => new THREE.Color(liveries[i]));
  const amber = new THREE.Color('#ffb54f'), coral = new THREE.Color('#ff6a61');
  const pale = new THREE.Color('#d7f2ff'), lilac = new THREE.Color('#dfb1ff');
  let showPath = true, showCollision = false;
  const dashCapacity = map ? 2048 : 512;
  const dashes = instances(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: amber, transparent: true, depthWrite: false }), dashCapacity);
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
  pennant.rotation.x = -Math.PI / 2;
  goal.add(pennant);

  const district = map && districtBounds(map);
  const scale = document.createElement('div');
  if (map) {
    scale.style.cssText = 'position:absolute;left:15px;bottom:6px;pointer-events:none;text-align:center;' +
      'color:#d7e5ed;font:12px var(--mono);text-shadow:0 1px 3px #08161d;border-bottom:2px solid;' +
      'padding:3px 0;background:#0a1c28a8';
    host.append(scale);
  }
  let following = !!fleet;
  let px = 1, zoom = fleet ? 36 : 1, x = cx, z = cz, fitDistrict = !!district && !fleet;
  function updateCamera() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    const full = Math.max(width / w, depth / h) * 1.06;
    if (district && fitDistrict) {
      x = (district.minX + district.maxX) / 2;
      z = (district.minZ + district.maxZ) / 2;
      const size = Math.max((district.maxX - district.minX + 2 * districtMargin) / w,
        (district.maxZ - district.minZ + 2 * districtMargin) / h);
      zoom = Math.max(1, full / size);
    }
    px = full / zoom;
    for(const {mesh} of controlMeshes)mesh.scale.setScalar(Math.max(1.6,px*9));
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
    camera.position.set(x, width * 2, z);
    camera.lookAt(x, 0, z);
    camera.updateProjectionMatrix();
  }
  function follow(on: boolean) {
    if (!fleet) return;
    following = on;
    if (on) {
      fitDistrict = false;
      zoom = Math.max(36, zoom);
      updateCamera();
    }
    followingChanged?.(on);
  }
  function island() { follow(false); fitDistrict = false; x = cx; z = cz; zoom = 1; updateCamera(); }
  function reset() {
    if (!district) return island();
    follow(false);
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
  let lastStatus: Int16Array | undefined;
  function ground(event: MouseEvent): Point {
    const rect = canvas.getBoundingClientRect();
    return {
      x: x + (event.clientX - rect.left - rect.width / 2) * px,
      z: z + (event.clientY - rect.top - rect.height / 2) * px,
    };
  }
  function showPins() { return px >= .55 && !showCollision; }
  function pick(point: Point) {
    if (!last) return 0;
    // Keep large vehicles easy to pick at overview scale, but never
    // let their extra click tolerance swallow a nearby pedestrian.
    const car = fleet?.pick(point, px, showPins());
    if (car?.distance === 0) return car.id;
    let best = Math.max(r, px * 5) ** 2, id = 0;
    for (let i = drivers; i < count; i++) {
      if (lastStatus?.[i] === RIDING) continue;
      const dx = point.x - last[2 * i], dz = point.z - last[2 * i + 1];
      const distance = dx * dx + dz * dz;
      if (distance < best) { best = distance; id = i + 1; }
    }
    return car?.id && (!id || car.distance < Math.sqrt(best) - r) ? car.id : id;
  }
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const before = ground(event);
    const delta = event.deltaY * (event.deltaMode === 0 ? 1 : 16);
    fitDistrict = false;
    zoom = THREE.MathUtils.clamp(zoom * Math.exp(-delta * .0016), 1, map ? 120 : 14);
    if (zoom === 1) return island();
    updateCamera();
    if (following) return;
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
    picked = move && event.shiftKey ? 0 : pick(ground(event));
  });
  canvas.addEventListener('pointermove', event => {
    if (pointer !== event.pointerId) return;
    const dx = event.clientX - startX, dy = event.clientY - startY;
    if (!drag && dx * dx + dy * dy < 16) return;
    if (!drag) follow(false);
    drag = true;
    fitDistrict = false;
    canvas.style.cursor = 'grabbing';
    x = originX - dx * px; z = originZ - dy * px;
    updateCamera();
  });
  canvas.addEventListener('lostpointercapture', () => { pointer = -1; canvas.style.cursor = ''; });
  canvas.addEventListener('pointerup', event => {
    if (pointer !== event.pointerId || drag) return;
    if (picked) { select(picked); follow(true); return; }
    if (!move) return;
    const p = ground(event);
    if (p.x < b.minX || p.x > b.maxX || p.z < b.minZ || p.z > b.maxZ) return move(null);
    move({ x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100 });
  });
  canvas.addEventListener('dblclick', event => {
    const id = pick(ground(event));
    if (id && last && !fleet) focus({ x: last[2 * id - 2], z: last[2 * id - 1] });
  });

  function path(sx: number, sz: number, route: Point[], driving: boolean) {
    goal.visible = dashes.visible = showPath && route.length > 0;
    if (!goal.visible) return;
    const end = route[route.length - 1];
    goal.position.set(end.x, .05, end.z);
    goal.scale.setScalar(Math.max(driving ? .45 : r, px * 6));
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
    reset, focus, island, follow,
    setSignals(heads:SignalHead[]){
      const states=new Map(heads.map(h=>[h.key,h]));
      for(const {marker,mesh} of controlMeshes){
        const state=states.get(marker.key);
        if(state)mesh.material=controlMaterial(marker.kind,state.color,state.vehicleColor);
      }
    },
    junctionCount: junctions.length,
    watchJunction() {
      if (!junctions.length) return;
      follow(false);
      fitDistrict = false;
      const point = junctions[nextJunction];
      x = point.x; z = point.z;
      zoom = 12;
      updateCamera();
      nextJunction = (nextJunction + 1) % junctions.length;
      return point;
    },
    overlays(nav: boolean, collision: boolean) { showPath = nav; showCollision = collision; },
    render(positions: Float32Array, blocked: Int16Array, selected: number, route: Point[],
           headings?: Float32Array, braking?: Uint8Array) {
      last = positions;
      lastStatus = blocked;
      clearance.visible = showCollision && walls.length > 0;
      const sx = positions[2 * selected - 2], sz = positions[2 * selected - 1];
      if (fleet && headings) fleet.render(positions, headings, braking, blocked, selected, showCollision, px);
      const driving = selected <= drivers;
      const centre = driving ? fleet!.centre(selected) : { x: sx, z: sz };
      if (following) {
        x = centre.x; z = centre.z;
        camera.position.set(x, width * 2, z);
      }
      // Pack walker dots first in the instance buffers. Append car pins
      // only at overview zoom, without changing the entity IDs on the wire.
      const pinCount = showPins() ? drivers : 0;
      bodies.count = outlines.count = walkers + pinCount;
      bodies.visible = outlines.visible = bodies.count > 0;
      radii.visible = showCollision && walkers > 0;
      radii.count = walkers;
      const scale = Math.max(1, px * 1.65 / r);
      for (let k = 0; k < walkers; k++) {
        const i = drivers + k;
        const wx = positions[i * 2], wz = positions[i * 2 + 1];
        const visiting = blocked[i] === VISITING;
        const riding = blocked[i] === RIDING;
        const obstructed = !visiting && !riding && blocked[i] !== 0;
        const color = visiting ? lilac : showCollision && obstructed ? coral : palette[k % palette.length];
        const dot = riding ? (px < .25 ? .5 : 0) : scale;
        mat.makeScale(dot, 1, dot);
        bodies.setMatrixAt(k, mat.setPosition(wx, riding ? 1.2 : i === selected - 1 ? r * 2 : r, wz));
        bodies.setColorAt(k, i === selected - 1 ? amber : color);
        outlines.setMatrixAt(k, mat.setPosition(wx, .022, wz));
        if (showCollision) {
          radii.setMatrixAt(k, mat.makeScale(riding ? 0 : 1, 1, riding ? 0 : 1).setPosition(wx, .03, wz));
          radii.setColorAt(k, obstructed ? coral : pale);
        }
      }
      if (pinCount && fleet && pins) {
        for (let i = 0; i < drivers; i++) {
          const p = fleet.centre(i + 1);
          mat.makeScale(px * 3 / r, 1, px * 3 / r);
          bodies.setMatrixAt(walkers + i, mat.setPosition(p.x, .8, p.z));
          bodies.setColorAt(walkers + i, i === selected - 1 ? amber : pins[i]);
          outlines.setMatrixAt(walkers + i, mat.setPosition(p.x, .7, p.z));
        }
      }
      if (bodies.visible) {
        bodies.instanceMatrix.needsUpdate = outlines.instanceMatrix.needsUpdate = true;
        bodies.instanceColor!.needsUpdate = true;
      }
      if (radii.visible) radii.instanceMatrix.needsUpdate = radii.instanceColor!.needsUpdate = true;
      const size = Math.max(r * 1.8, px * 10);
      active.visible = !driving || px >= .25;
      active.position.set(centre.x, .25, centre.z);
      active.scale.setScalar(driving ? px * 12 : size);
      const other = blocked[selected - 1];
      // Nearby blocking vehicles get red brackets around the actual box.
      // Use rings for pedestrians and for distant, sub-pixel vehicles.
      blocker.visible = showCollision && other > 0 && (other > drivers || px >= .25);
      if (blocker.visible) {
        const car = other <= drivers ? fleet!.centre(other) : undefined;
        blocker.position.set(car?.x ?? positions[other * 2 - 2], .25, car?.z ?? positions[other * 2 - 1]);
        blocker.scale.setScalar(car ? px * 10 : size * .85);
      }
      path(sx, sz, other === VISITING ? [] : route, driving);
      renderer.render(scene, camera);
    },
    dispose() {
      resize.disconnect();
      fleet?.dispose();
      scene.traverse(obj => {
        if (obj instanceof THREE.InstancedMesh) obj.dispose();
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          obj.material.dispose();
        }
      });
      texture.dispose();
      controlGeometry.dispose();
      for(const mat of markerMaterials.values()){mat.map?.dispose();mat.dispose();}
      atlas?.dispose();
      renderer.dispose();
      scale.remove();
      canvas.remove();
    },
  };
}
