import {
  bounds, crossingTestMap, crossingWidth, districtBounds, engineeringMap, halfStreet, laneWidth,
  lotGeometry, networkMap, starterMap, streetPoint, validateMap,
  type IslandMap, type Lot, type Road,
} from './map.js';
import { corners, polygon } from './geometry.js';
import { compileNetwork, maxBend, pavementPoint, roadSections, streetProfiles } from './network.js';
import { createTurnPanel } from './turnPanel.js';
import type { Point, Rect } from './world.js';

const guides = {
  pan: 'Drag to pan. Choose a tool to change the map.',
  street: 'Click two points (40–800 m). Extend straight ends or join curve tips.',
  lot: 'Click near the lot centre. A walkway connects to the sidewalk automatically.',
  crossing: 'Click to place the mid-block crossing. Junction crossings are fixed.',
  turn: 'Click a junction to inspect its turns. Choose District to zoom out.',
  erase: 'Click a lot or street to remove it. Removing a street also removes its lots.',
};
type Tool = keyof typeof guides;
type Network = ReturnType<typeof compileNetwork>;
type Preview = {
  map: IslandMap; label: string; area: Rect; erase?: boolean;
  ends?: Point[]; crossingRoad?: number; warning?: string; network?: Network;
};
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const snap = (n: number) => 2 * Math.round(n / 2);
const halfMetre = (n: number) => Math.round(n * 2) / 2;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export function mapSummary(map: IslandMap, network = compileNetwork(map.roads)) {
  return ['1 km²', plural(map.roads.length, 'street'), plural(network.junctions.length, 'junction'),
    plural(map.lots.length, 'lot')].join(' · ');
}

function nextId(items: { id: number }[]) {
  let id = 1;
  while (items.some(item => item.id === id)) id++;
  return id;
}
function contains(r: Rect, p: Point) {
  if (p.x < r.minX || p.x > r.maxX || p.z < r.minZ || p.z > r.maxZ) return false;
  if (!r.outline) return true;
  let inside = false, prev = r.outline[r.outline.length - 1];
  for (const next of r.outline) {
    if ((next.z > p.z) !== (prev.z > p.z) &&
        p.x < next.x + (prev.x - next.x) * (p.z - next.z) / (prev.z - next.z)) inside = !inside;
    prev = next;
  }
  return inside;
}

// Join the two edges of the actual tiles into one highlight. A curved
// street's bounding box can include entire lots that do not touch it.
function streetArea(road: Road, crossing = false): Rect {
  const half = crossing ? laneWidth : halfStreet;
  const start = crossing ? road.crossing - crossingWidth / 2 : -road.length / 2;
  const end = crossing ? road.crossing + crossingWidth / 2 : road.length / 2;
  const tiles = roadSections(road, -half, half, start, end);
  if (tiles.length === 1) return tiles[0];
  const left = [pavementPoint(road, start, -half)], right = [pavementPoint(road, start, half)];
  for (const tile of tiles) {
    const points = corners(tile);
    left.push(points[!tile.outline && road.axis === 'z' ? 3 : 1]);
    right.push(points[2]);
  }
  return polygon([...left, ...right.reverse()]);
}
const reason = (e: unknown) => e instanceof Error ? e.message : 'Invalid map.';

// A join is measured against the actual centreline. At the tip of a
// street, snap both coordinates so drawing a corner works in either order.
function streetSnap(map: IslandMap, p: Point, direction?: Road['axis']) {
  let best: { point: Point; road: Road; end: boolean } | undefined;
  let distance = Infinity;
  for (const road of map.roads) {
    if (road.axis === direction) continue;
    const along = road.axis, across = along === 'x' ? 'z' : 'x';
    const d = Math.abs(p[across] - road[across]);
    const offset = p[along] - road[along], half = road.length / 2;
    if (d > halfStreet || d >= distance || Math.abs(offset) > half + halfStreet) continue;
    const end = Math.abs(offset) >= half - halfStreet;
    if (road.bend && !end) continue;
    distance = d;
    const point = { x: snap(p.x), z: snap(p.z) };
    point[across] = road[across];
    if (end) point[along] = road[along] + Math.sign(offset) * half;
    best = { point, road, end };
  }
  return best;
}

function streetPreview(map: IslandMap, from: Point, to: Point, bend: number): Preview {
  const axis = Math.abs(to.x - from.x) >= Math.abs(to.z - from.z) ? 'x' : 'z';
  const across = axis === 'x' ? 'z' : 'x';
  const tip = streetSnap(map, from, across);
  if (tip?.end && !tip.road.bend && !bend) {
    const { point, road } = tip;
    const sign = Math.sign(point[axis] - road[axis]);
    const hit = streetSnap(map, { ...point, [axis]: to[axis] }, axis);
    const delta = hit ? hit.point[axis] - point[axis] : snap(to[axis] - point[axis]);
    if (sign * delta > 0) {
      // Keep all world-space positions fixed when the street centre moves.
      const shift = delta / 2;
      const longer = { ...road, [axis]: road[axis] + shift, length: road.length + Math.abs(delta),
        crossing: road.crossing - shift };
      const roads = map.roads.map(r => r === road ? longer : r);
      const lots = map.lots.map(l => l.road === road.id ? { ...l, offset: l.offset - shift } : l);
      return { map: { ...map, roads, lots }, area: streetArea(longer),
        ends: [point, { ...point, [axis]: point[axis] + delta }],
        label: `Extend street ${road.id} by ${Math.abs(delta)} m · ${longer.length} m total`,
        warning: Number.isInteger(shift) ? undefined : 'This join would put the street centre between metres.' };
    }
  }
  const a = streetSnap(map, from, axis);
  const start = { x: snap(from.x), z: snap(from.z) };
  if (a) start[axis] = a.point[axis];
  if (a?.end) start[across] = a.point[across];
  const b = streetSnap(map, { ...start, [axis]: to[axis] }, axis);
  if (b?.end && !a?.end) start[across] = b.point[across];
  // The centre must be integral even when an imported road is on an odd metre.
  if (b && !a) start[axis] = b.point[axis] + snap(from[axis] - b.point[axis]);
  const finish = { ...start };
  finish[axis] = b ? b.point[axis] : start[axis] + snap(to[axis] - start[axis]);
  const length = Math.abs(finish[axis] - start[axis]);
  const limit = maxBend(length);
  const road: Road = { id: nextId(map.roads), axis, length, crossing: 0,
    x: (start.x + finish.x) / 2, z: (start.z + finish.z) / 2 };
  if (bend) road.bend = clamp(bend, -limit, limit);
  const snaps = [a, b].flatMap(hit => hit ? [hit.road.id] : []);
  let warning;
  if (length < 40 || length > 800) warning = 'Choose endpoints 40–800 m apart.';
  else if (Math.abs(bend) > limit) warning = `Maximum bend for ${length} m is ${limit} m. Lengthen the street or reduce the bend.`;
  else if (!Number.isInteger(road.x) || !Number.isInteger(road.z)) {
    warning = 'This join would put the centre between metres. Change an endpoint.';
  }
  return { map: { ...map, roads: [...map.roads, road] }, area: streetArea(road),
    ends: [start, finish], warning,
    label: `${length} m` + (snaps.length ? ' · Snapped to street ' + snaps.join(' and ') : '') };
}

function lotPreview(map: IslandMap, p: Point, width: number, depth: number, setback: number, driveway: boolean): Preview | undefined {
  const id = nextId(map.lots);
  let nearest: Preview | undefined, distance = Infinity;
  for (const road of map.roads) {
    const across = road.axis === 'x' ? 'z' : 'x';
    const delta = p[road.axis] - road[road.axis];
    // The footprint may overhang a dead end. Validation checks the actual entrances.
    const end = road.length / 2;
    const along = clamp(halfMetre(delta), -end, end);
    const side = p[across] < streetPoint(road, along, 0)[across] ? -1 : 1;
    // Magnetise adjacent frontages. Never displace an existing lot.
    let offset = along, best = 6;
    for (const lot of map.lots) {
      if (lot.road !== road.id || lot.side !== side) continue;
      for (const sign of [-1, 1]) {
        const edge = lot.offset + sign * Math.ceil(lot.width + width) / 2;
        if (Math.abs(edge) <= end && Math.abs(edge - along) < best) {
          best = Math.abs(edge - along);
          offset = edge;
        }
      }
    }
    const lot: Lot = { id, road: road.id, width, depth, side, offset };
    if (setback) lot.setback = setback;
    if (driveway) lot.driveway = true;
    const area = lotGeometry(road, lot).footprint;
    const d = Math.hypot(p.x - (area.minX + area.maxX) / 2, p.z - (area.minZ + area.maxZ) / 2);
    if (d >= distance || d > Math.hypot(width, depth) / 2 + 5) continue;
    distance = d;
    nearest = { map: { ...map, lots: [...map.lots, lot] }, area,
      label: `${width} × ${depth} m lot · Street ${road.id} · Offset ${offset} m` };
  }
  return nearest;
}

function pickPreview(map: IslandMap, p: Point, erase: boolean): Preview | undefined {
  for (const road of map.roads) {
    const area = streetArea(road);
    if (erase) {
      const lots = map.lots.filter(l => l.road === road.id);
      for (const lot of lots) {
        const footprint = lotGeometry(road, lot).footprint;
        if (contains(footprint, p)) return { erase, area: footprint, label: `Remove lot ${lot.id}`,
          map: { ...map, lots: map.lots.filter(l => l !== lot) } };
      }
      if (contains(area, p)) return { erase, area,
        label: `Remove street ${road.id} and ${lots.length} attached lot${lots.length === 1 ? '' : 's'}`,
        map: { ...map, roads: map.roads.filter(r => r !== road), lots: map.lots.filter(l => l.road !== road.id) } };
    } else if (contains(area, p)) {
      const end = Math.floor((road.length - crossingWidth) / 2 - 10);
      const station = clamp(Math.round(p[road.axis] - road[road.axis]), -end, end);
      let crossing = station;
      if (road.bend) {
        // A click on the sidewalk should move the nearest perpendicular crossing.
        let best = Infinity;
        for (let u = Math.max(-end, station - halfStreet); u <= Math.min(end, station + halfStreet); u++) {
          const centre = streetPoint(road, u, 0);
          const distance = Math.hypot(p.x - centre.x, p.z - centre.z);
          if (distance < best) { best = distance; crossing = u; }
        }
      }
      const moved = { ...road, crossing };
      return { area: streetArea(moved, true), crossingRoad: road.id, label: `Street ${road.id} · Mid-block offset ${crossing} m`,
        map: { ...map, roads: map.roads.map(r => r === road ? moved : r) } };
    }
  }
}

// The draft has no link to live poses. Only Apply submits a complete candidate.
export function createEditor(apply: (map: IslandMap) => void) {
  const dialog = document.createElement('dialog');
  dialog.id = 'editor';
  dialog.setAttribute('aria-labelledby', 'map-title');
  const icon = (path: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  dialog.innerHTML = `
    <div class="map-head">
      <div class="map-summary"><h2 id="map-title">Map editor</h2><small id="map-count"></small></div>
      <button data-action="engineering">Road lab</button>
      <button data-action="network">Street network</button>
      <button data-action="crossing-test">Crossing test</button>
      <button data-action="starter">Starter map</button>
      <button data-action="clear">Clear map</button>
      <button data-action="load">Load map</button>
      <input hidden type="file" accept=".json,application/json">
      <button data-action="save">Save map</button>
    </div>
    <div class="map-bar">
      <button data-tool="pan">${icon('M2 12h20M12 2v20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3')}Pan</button>
      <button data-tool="street">${icon('M7 2L3 22M17 2l4 20M12 2v4m0 4v4m0 4v4')}Street</button>
      <button data-tool="lot">${icon('M3 3h18v18H3zM7 7h10v9H7zM12 16v5')}Lot</button>
      <button data-tool="crossing">${icon('M2 4h20M2 20h20M4 7v10M8 7v10M12 7v10M16 7v10M20 7v10')}Crosswalk</button>
      <button data-tool="turn">${icon('M6 21v-6a9 9 0 0 1 9-9h6M16 1l5 5-5 5M6 10V2')}Turns</button>
      <button data-tool="erase">${icon('M3 14L14 3l7 7-11 11H8l-5-5zM8 9l7 7M10 21h12')}Erase</button>
      <div class="map-history">
        <button data-action="undo" title="Undo (Ctrl+Z)">${icon('M9 4L3 10l6 6M3 10h12a6 6 0 0 1 0 12')}Undo</button>
        <button data-action="redo" title="Redo (Ctrl+Shift+Z)">${icon('M15 4l6 6-6 6M21 10H9a6 6 0 0 0 0 12')}Redo</button>
      </div>
    </div>
    <div class="map-options">
      <div id="street-size" hidden>
        <label>Bend (m) <input id="street-bend" type="number" min="-80" max="80" value="0" required></label>
        <span>0 straight · + south or east · − north or west</span>
        <span>${streetProfiles.map(p => `${p.lanes} lanes${p.enabled ? '' : ' (planned)'}`).join(' · ')} · Both with sidewalks</span>
      </div>
      <div id="lot-size" hidden>
        <label>Frontage (m) <input id="lot-width" type="number" min="6" max="500" step="0.5" value="36" required></label>
        <label>Depth (m) <input id="lot-depth" type="number" min="6" max="500" step="0.5" value="38" required></label>
        <label>Setback (m) <input id="lot-setback" type="number" min="0" max="100" step="0.5" value="0" required></label>
        <label><input id="lot-driveway" type="checkbox">Driveway</label>
      </div>
      <div id="turn-panel" hidden></div>
    </div>
    <div class="map-canvas">
      <canvas aria-label="Island map. Click to edit, drag to pan and scroll to zoom."></canvas>
      <div class="map-zoom">
        <button data-action="district">District</button><button data-action="island">Island</button>
        <button data-action="out" aria-label="Zoom out">−</button><button data-action="in" aria-label="Zoom in">+</button>
      </div>
    </div>
    <div class="map-help">
      <output role="status"></output><span>Drag to pan · Scroll to zoom · Right-click or Esc to cancel</span>
    </div>
    <div class="map-actions">
      <span>Local draft · Apply restarts for everyone.</span>
      <button data-action="cancel">Cancel</button>
      <button data-action="apply">Apply &amp; restart</button>
    </div>`;
  document.body.append(dialog);
  const canvas = dialog.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  const message = dialog.querySelector<HTMLOutputElement>('.map-help output')!;
  const action = (name: string) => dialog.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
  const file = dialog.querySelector<HTMLInputElement>('[type=file]')!;
  const bendField = dialog.querySelector<HTMLInputElement>('#street-bend')!;
  const widthField = dialog.querySelector<HTMLInputElement>('#lot-width')!;
  const depthField = dialog.querySelector<HTMLInputElement>('#lot-depth')!;
  const setbackField = dialog.querySelector<HTMLInputElement>('#lot-setback')!;
  const drivewayField = dialog.querySelector<HTMLInputElement>('#lot-driveway')!;
  const lotFields = [widthField, depthField, setbackField];
  const turnPanel = dialog.querySelector<HTMLElement>('#turn-panel')!;
  const turns = createTurnPanel(turnPanel, draw);
  const tools = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-tool]'));
  const undo: IslandMap[] = [], redo: IslandMap[] = [];
  let draft: IslandMap, network: Network;
  let tool: Tool = 'pan';
  let anchor: Point | undefined, hover: Point | undefined;
  let frame: Rect | undefined;
  let x = 0, z = 0, zoom = 1, scale = 1;
  let loading = 0;
  const w = () => canvas.clientWidth, h = () => canvas.clientHeight;
  function hint(text: string, error = false) {
    if (message.textContent !== text) message.textContent = text;
    message.classList.toggle('error', error);
  }

  function fit(area: Rect, padding = 60) {
    frame = { minX: area.minX - padding / 2, maxX: area.maxX + padding / 2,
      minZ: area.minZ - padding / 2, maxZ: area.maxZ + padding / 2 };
    x = (area.minX + area.maxX) / 2;
    z = (area.minZ + area.maxZ) / 2;
    zoom = Math.min(w() / (frame.maxX - frame.minX), h() / (frame.maxZ - frame.minZ));
    hover = undefined;
    draw();
  }
  function district() { fit(draft.roads.length ? districtBounds(draft) : bounds); }
  function changeZoom(factor: number, at = { x, z }) {
    frame = undefined;
    const next = clamp(zoom * factor, Math.min(w(), h()) / 1060, 30);
    x = clamp(at.x + (x - at.x) * zoom / next, bounds.minX, bounds.maxX);
    z = clamp(at.z + (z - at.z) * zoom / next, bounds.minZ, bounds.maxZ);
    zoom = next;
    draw();
  }

  function proposalAt(p: Point): Preview | undefined {
    if (tool === 'street' && anchor && bendField.validity.valid) return streetPreview(draft, anchor, p, bendField.valueAsNumber);
    if (tool === 'lot' && lotFields.every(f => f.validity.valid)) {
      return lotPreview(draft, p, widthField.valueAsNumber, depthField.valueAsNumber,
        setbackField.valueAsNumber, drivewayField.checked);
    }
    if (tool === 'crossing') {
      const fixed = network.crossings.find(c => c.automatic && contains(c.area, p));
      if (fixed) return { area: fixed.area, map: draft, label: '', warning: 'Junction crossing · Fixed to the street.' };
    }
    if (tool === 'crossing' || tool === 'erase') return pickPreview(draft, p, tool === 'erase');
  }

  // Preview and commit must agree even when the user clicks without hovering.
  function preview(p: Point) {
    const change = proposalAt(p);
    if (!change || change.warning || !change.map.roads.length) return change;
    try {
      change.map = validateMap(change.map);
      const next = compileNetwork(change.map.roads);
      change.network = next;
      if (change.crossingRoad && !next.crossings.some(c => c.road === change.crossingRoad && !c.automatic)) {
        change.warning = 'Leave 10 m between crossing edges. Junction crossings are fixed.';
      }
      if (change.ends) {
        const added = next.junctions.length - network.junctions.length;
        change.label += ' · ' + plural(added, 'new junction');
      }
    } catch (e) { change.warning = reason(e); }
    return change;
  }

  function draw() {
    if (!dialog.open || !w() || !h()) return;
    const proposal = hover && preview(hover);
    const warning = proposal?.warning;
    const show = proposal && !proposal.erase && !warning ? proposal : undefined;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w(), h());
    ctx.save();
    ctx.translate(w() / 2 - x * zoom, h() / 2 - z * zoom);
    ctx.scale(zoom, zoom);
    paint(ctx, show?.map ?? draft, show?.network ?? network, zoom);
    if (tool === 'turn') turns.paint(ctx, zoom);
    if (proposal) {
      ctx.strokeStyle = warning || proposal.erase ? '#ff927c' : '#72ffcf';
      ctx.fillStyle = ctx.strokeStyle + '36';
      ctx.lineWidth = 2 / zoom;
      ctx.beginPath();
      trace(ctx, proposal.area);
      ctx.fill();
      ctx.stroke();
    }
    const cursor = anchor ?? hover;
    const snapTo = tool === 'street' && cursor ? streetSnap(draft, cursor) : undefined;
    if (tool === 'street' && cursor) {
      const point = snapTo?.point ?? { x: snap(cursor.x), z: snap(cursor.z) };
      for (const p of proposal?.ends ?? [point]) {
        ctx.fillStyle = '#ffe0ad';
        ctx.beginPath();
        ctx.arc(p.x, p.z, 5 / zoom, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    const metres = [1, 2, 5, 10, 20, 50, 100, 200, 500].filter(n => n * zoom < w() * .25).pop() ?? 1;
    ctx.lineWidth = 1.5;
    ctx.fillStyle = ctx.strokeStyle = '#d1e6ea';
    ctx.font = '12px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(metres + ' m', 15, h() - 24);
    ctx.beginPath();
    ctx.moveTo(15, h() - 19); ctx.lineTo(15, h() - 14);
    ctx.lineTo(15 + metres * zoom, h() - 14); ctx.lineTo(15 + metres * zoom, h() - 19);
    ctx.stroke();
    if (hover) {
      ctx.textAlign = 'right';
      ctx.fillText(`X ${Math.round(hover.x)}   Z ${Math.round(hover.z)} m`, w() - 16, h() - 14);
    }
    const help = anchor ? 'Click an end point. Esc cancels this street.' :
      snapTo ? `Snap to street ${snapTo.road.id}${snapTo.end ? ' end' : ''}` : guides[tool];
    hint(warning || proposal?.label || help, !!warning);
  }

  function choose(value: Tool) {
    tool = value;
    anchor = hover = undefined;
    canvas.style.cursor = value === 'pan' ? 'grab' : 'crosshair';
    for (const button of tools) button.setAttribute('aria-pressed', String(button.dataset.tool === value));
    dialog.querySelector<HTMLElement>('#street-size')!.hidden = value !== 'street';
    dialog.querySelector<HTMLElement>('#lot-size')!.hidden = value !== 'lot';
    turnPanel.hidden = value !== 'turn';
    if (value === 'turn') turns.update(draft, network);
    draw();
  }
  for (const button of tools) button.onclick = () => choose(button.dataset.tool as Tool);

  function update(map: IslandMap) {
    draft = map;
    network = compileNetwork(draft.roads);
    dialog.querySelector('#map-count')!.textContent = mapSummary(map, network);
    action('apply').disabled = action('save').disabled = !draft.roads.length;
    action('undo').disabled = !undo.length;
    action('redo').disabled = !redo.length;
    choose(tool);
  }
  function commit(next: IslandMap) {
    if (JSON.stringify(next) === JSON.stringify(draft)) return choose(tool);
    if (undo.length >= 100) undo.shift();
    undo.push(draft);
    redo.length = 0;
    update(next);
  }
  function history(from: IslandMap[], to: IslandMap[]) {
    const item = from.pop();
    if (item) { to.push(draft); update(item); }
  }
  action('undo').onclick = () => history(undo, redo);
  action('redo').onclick = () => history(redo, undo);
  function preset(map: IslandMap) {
    loading++;
    commit(validateMap(map));
    district();
  }
  action('clear').onclick = () => {
    loading++;
    commit({ version: 1, roads: [], lots: [] });
    choose('street');
    district();
  };
  action('starter').onclick = () => preset(starterMap());
  action('crossing-test').onclick = () => preset(crossingTestMap());
  action('network').onclick = () => preset(networkMap());
  action('engineering').onclick = () => preset(engineeringMap());
  action('district').onclick = district;
  action('island').onclick = () => fit(bounds);
  action('out').onclick = () => changeZoom(1 / 1.5);
  action('in').onclick = () => changeZoom(1.5);
  action('save').onclick = () => {
    const link = document.createElement('a');
    link.download = 'simisland-map.json';
    link.href = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 15000);
    hint('Map downloaded. Apply to run it on the server.');
  };
  action('load').onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    file.value = '';
    const token = ++loading;
    try {
      if (selected.size > 65536) throw new Error('Choose a map file no larger than 64 KB.');
      const text = await selected.text();
      if (token !== loading) return;
      const map = validateMap(JSON.parse(text));
      commit(map);
      district();
      hint('Map loaded into the draft. Apply to run it on the server.');
    } catch (e) {
      if (token === loading) hint(e instanceof SyntaxError ? 'Invalid JSON. Choose a SimIsland map.' : reason(e), true);
    }
  };
  function submitting(pending: boolean) {
    // Freeze the exact submission until the shared run changes or the
    // server rejects it. Cancel any file read that could replace the draft.
    dialog.inert = pending;
    if (pending) loading++;
  }
  action('apply').onclick = () => {
    submitting(true);
    hint('Submitting the map to the server…');
    apply(draft);
  };
  action('cancel').onclick = () => dialog.close();

  function point(e: MouseEvent) {
    const box = canvas.getBoundingClientRect();
    return { x: x + (e.clientX - box.left - box.width / 2) / zoom,
      z: z + (e.clientY - box.top - box.height / 2) / zoom };
  }
  function place(p: Point) {
    if (dialog.inert || tool === 'pan') return;
    if (tool === 'turn') {
      const junction = turns.select(p);
      if (!junction) return hint('Click inside a junction to inspect it.', true);
      fit({ minX: junction.x - 36, maxX: junction.x + 36, minZ: junction.z - 36, maxZ: junction.z + 36 }, 0);
      return;
    }
    if (tool === 'street' && !bendField.reportValidity()) return;
    if (tool === 'street' && !anchor) {
      if (!contains(bounds, p)) return hint('Choose a point inside the island.', true);
      anchor = p;
      hover = undefined;
      return draw();
    }
    if (tool === 'lot' && !lotFields.every(f => f.reportValidity())) return;
    const proposal = preview(p);
    if (!proposal) return hint(guides[tool], true);
    if (proposal.warning) return hint(proposal.warning, true);
    commit(proposal.map);
    if (!draft.roads.length) hint('Draw a street to start a new map, or undo to restore the previous street.');
  }
  function cancel() { choose(anchor ? tool : 'pan'); }
  dialog.addEventListener('cancel', event => {
    if (dialog.inert) return event.preventDefault();
    if (anchor || tool !== 'pan') { event.preventDefault(); cancel(); }
  });
  dialog.addEventListener('keydown', event => {
    if (dialog.inert || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      action(event.shiftKey ? 'redo' : 'undo').click();
    }
  });
  canvas.oncontextmenu = e => { e.preventDefault(); cancel(); };
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    hover = point(e);
    changeZoom(Math.exp(-e.deltaY * (e.deltaMode === 0 ? .0016 : .025)), hover);
  }, { passive: false });
  let drag: { id: number; start: Point; moved: boolean } | undefined;
  canvas.onpointerdown = e => {
    if (e.button !== 0 || drag) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, start: point(e), moved: false };
  };
  canvas.onpointermove = e => {
    hover = point(e);
    if (drag?.id === e.pointerId) {
      const dx = drag.start.x - hover.x, dz = drag.start.z - hover.z;
      if (!drag.moved && Math.hypot(dx, dz) * zoom < 4) return;
      drag.moved = true;
      frame = undefined;
      canvas.style.cursor = 'grabbing';
      x = clamp(x + dx, bounds.minX, bounds.maxX);
      z = clamp(z + dz, bounds.minZ, bounds.maxZ);
      hover = undefined;
    }
    draw();
  };
  canvas.onpointerup = e => {
    if (drag?.id === e.pointerId && !drag.moved) place(point(e));
  };
  canvas.onlostpointercapture = () => {
    drag = undefined;
    canvas.style.cursor = tool === 'pan' ? 'grab' : 'crosshair';
  };
  canvas.onpointerleave = () => { hover = undefined; draw(); };
  function resize() {
    if (!dialog.open) return;
    scale = Math.min(2, window.devicePixelRatio);
    canvas.width = Math.round(w() * scale);
    canvas.height = Math.round(h() * scale);
    if (frame) fit(frame, 0);
    else draw();
  }
  new ResizeObserver(resize).observe(canvas);
  dialog.onclose = () => { loading++; drag = undefined; };
  return {
    open(map: IslandMap) {
      submitting(false);
      undo.length = redo.length = 0;
      tool = 'pan';
      dialog.showModal();
      update(validateMap(map));
      resize();
      district();
    },
    close() { dialog.close(); },
    isOpen() { return dialog.open; },
    error(message: string) {
      if (!dialog.open) return;
      submitting(false);
      hint(message, true);
    },
  };
}

function trace(ctx: CanvasRenderingContext2D, r: Rect) {
  if (r.outline) {
    ctx.moveTo(r.outline[0].x, r.outline[0].z);
    for (let i = 1; i < r.outline.length; i++) ctx.lineTo(r.outline[i].x, r.outline[i].z);
    ctx.closePath();
  } else ctx.rect(r.minX, r.minZ, r.maxX - r.minX, r.maxZ - r.minZ);
}

// Paint in world metres using the same footprints as collision and navigation.
function paint(ctx: CanvasRenderingContext2D, map: IslandMap, network: Network, zoom: number) {
  // Fill adjacent tiles together to avoid antialias seams along bends.
  const band = (tiles: Rect[], color: string) => {
    ctx.beginPath();
    for (const tile of tiles) trace(ctx, tile);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const box = (r: Rect, color: string, edge?: string) => {
    ctx.beginPath();
    trace(ctx, r);
    ctx.fillStyle = color;
    ctx.fill();
    if (edge) {
      ctx.strokeStyle = edge;
      ctx.lineWidth = 1 / zoom;
      ctx.stroke();
    }
  };
  box(bounds, '#203745', '#82b8b9');
  const step = zoom >= 8 ? 1 : zoom >= 2 ? 5 : zoom >= .6 ? 10 : 50;
  ctx.lineWidth = 1 / zoom;
  for (let i = -500 + step; i < 500; i += step) {
    ctx.strokeStyle = i % (step * 5) ? '#29424e' : '#354e5d';
    ctx.beginPath();
    ctx.moveTo(-500, i); ctx.lineTo(500, i);
    ctx.moveTo(i, -500); ctx.lineTo(i, 500);
    ctx.stroke();
  }
  band(network.sidewalks, '#70858d');
  band(network.surfaces, '#152531');
  band(network.kerbs, '#b0bfc2');
  band(network.dashes, '#edc177');
  band(network.stopLines, '#d7e5e5');
  for (const crossing of network.crossings) band(crossing.stripes, '#d7e5e5');
  for (const road of map.roads) {
    for (const lot of map.lots.filter(l => l.road === road.id)) {
      const { footprint, pad, access, walk, drive } = lotGeometry(road, lot);
      box(footprint, '#214d4b', '#548984');
      if (drive) box(drive, '#53676f');
      box(walk, '#a2bec2');
      box(pad, '#456373', '#7293a1');
      ctx.fillStyle = '#9cc4c6';
      ctx.beginPath();
      ctx.arc(access.x, access.z, 1.2, 0, 2 * Math.PI);
      ctx.fill();
      if (Math.min(lot.width, lot.depth) * zoom > 50) {
        ctx.fillStyle = '#deecf4';
        ctx.font = `600 ${12 / zoom}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(lot.id), (pad.minX + pad.maxX) / 2, (pad.minZ + pad.maxZ) / 2,
          (pad.maxX - pad.minX) * .85);
      }
    }
  }
}
