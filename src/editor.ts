import { controlApproaches, controlLabMap, controlMarkers, controlNames, controlProposal, pruneControls, removeControl, type ControlKind } from './controls.js';
import { paintControl } from './controlView.js';
import { avenueLabMap, busLabMap, busLayout, busLayouts, busNetwork } from './busLayout.js';
import {
  bounds, crossingTestMap, crossingWidth, districtBounds, engineeringMap,
  editableMap, lotGeometry, MAX_LOTS, networkMap, starterMap, streetPoint, twoLotMap, validateMap,
  type IslandMap, type Lot, type Road,
} from './map.js';
import { corners, polygon } from './geometry.js';
import { compileNetwork, pavementPoint, roadSections, roadStation, roadAsphalt, roadHalf } from './network.js';
import { parkingLayouts, parkingSize } from './parkingLayout.js';
import { pathMetrics } from './roadPath.js';
import { crosswalkChange, distance as separation, roadProposal, type Piece } from './roadTools.js';
import { snapRadius, streetTarget, type Span, type Target } from './streetDraft.js';
import { bendConflicts } from './turns.js';
import type { Point, Rect } from './world.js';

const guides = {
  pan: 'Drag to pan. Choose a tool to change the map.',
  roads: 'Snap to a blue end or a gold junction, or start on open ground.',
  lot: `Click near the lot centre. A walkway connects to the sidewalk automatically. Up to ${MAX_LOTS} lots.`,
  'bus-stop': 'Click the desired side of a straight road to place a recessed bay.',
  'bus-route': 'Click stops in travel order, then Finish route. The last stop loops back to the first.',
  controls: 'Select a control, then click its inbound approach, junction centre or marked crosswalk.',
  crossing: 'Click a road to add a crosswalk. Click existing stripes to remove them.',
  erase: 'Remove a control, crosswalk, lot or road. Removing a road also removes its lots.',
};
type Tool = keyof typeof guides;
type Network = ReturnType<typeof compileNetwork>;
type Layouts = ReturnType<typeof parkingLayouts>;
type Preview = {
  map: IslandMap; label: string; area: Rect; erase?: boolean;
  street?: Road; lot?: Lot; span?: Span; warning?: string; network?: Network;
};
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const halfMetre = (n: number) => Math.round(n * 2) / 2;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export function mapSummary(map: IslandMap, network = compileNetwork(map.roads)) {
  return ['1 km²', plural(map.roads.length, 'road'),
    plural(network.nodes.filter(j => j.kind !== 'continuation').length, 'junction'),
    plural(network.crossings.length, 'crosswalk'),
    plural(map.lots.length, 'lot'), ...(map.controls?.length?[plural(map.controls.length,'control')]:[]), ...(map.busStops?.length ? [plural(map.busStops.length,'bus stop'),plural(map.busRoutes?.length??0,'route')] : [])].join(' · ');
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
function streetArea(road: Road, crossing?: number): Rect {
  const half = crossing !== undefined ? roadAsphalt(road) : roadHalf(road);
  const start = crossing !== undefined ? crossing - crossingWidth / 2 : -road.length / 2;
  const end = crossing !== undefined ? crossing + crossingWidth / 2 : road.length / 2;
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

function lotPreview(map: IslandMap, p: Point, width: number, depth: number, setback: number,
                    driveway: boolean, parking: Lot['parking']): Preview | undefined {
  const id = nextId(map.lots);
  let nearest: Preview | undefined, distance = Infinity;
  for (const road of map.roads) {
    const across = road.axis === 'x' ? 'z' : 'x';
    const delta = road.path ? roadStation(road, p) : p[road.axis] - road[road.axis];
    // The footprint may overhang a dead end. Validation checks the actual entrances.
    const end = road.length / 2;
    const along = clamp(halfMetre(delta), -end, end);
    const centre = streetPoint(road, along, 0), normal = streetPoint(road, along, 1);
    const negative = road.path ? (p.x - centre.x) * (normal.x - centre.x) + (p.z - centre.z) * (normal.z - centre.z) < 0 :
      p[across] < centre[across];
    const side = negative ? -1 : 1;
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
    if (parking) lot.parking = parking;
    let area: Rect;
    try { area = lotGeometry(road, lot).footprint; }
    catch { continue; } // The requested frontage may not fit inside this bend.
    const d = Math.hypot(p.x - (area.minX + area.maxX) / 2, p.z - (area.minZ + area.maxZ) / 2);
    if (d >= distance || d > Math.hypot(width, depth) / 2 + 5) continue;
    distance = d;
    nearest = { map: { ...map, lots: [...map.lots, lot] }, area, lot,
      label: `${width} × ${depth} m lot · Road ${road.id} · Offset ${offset} m` };
  }
  return nearest;
}

function pickPreview(map: IslandMap, network: Network, p: Point, erase: boolean): Preview | undefined {
  for (const road of map.roads) {
    const area = streetArea(road);
    if (contains(area, p)) {
      const change = crosswalkChange(map, network, road, p);
      if (!erase || change.erase) return { ...change, area: streetArea(road, change.offset) };
    }
    if (erase) {
      const lots = map.lots.filter(l => l.road === road.id);
      for (const lot of lots) {
        const footprint = lotGeometry(road, lot).footprint;
        if (contains(footprint, p)) return { erase, area: footprint, label: `Remove lot ${lot.id}`,
          map: { ...map, lots: map.lots.filter(l => l !== lot) } };
      }
      if (contains(area, p)) return { erase, area,
        label: `Remove road ${road.id} and ${lots.length} attached lot${lots.length === 1 ? '' : 's'}`,
        map: { ...map, roads: map.roads.filter(r => r !== road), lots: map.lots.filter(l => l.road !== road.id), ...(map.busStops && {busStops:map.busStops.filter(s=>s.road!==road.id),busRoutes:(map.busRoutes??[]).flatMap(r=>{const stops=r.stops.filter(id=>map.busStops!.some(s=>s.id===id&&s.road!==road.id));return stops.length>=2?[{...r,stops}]:[];})}) } };
    }
  }
}

// The piece icons show the kerbs and centre line at the same scale.
function pieceButton(key: Piece, name: string, d: string, tip: string) {
  return `<button data-shape="${key}" title="${tip}" aria-pressed="${key === 'straight'}">
    <svg viewBox="0 0 60 36" aria-hidden="true">
      <path d="${d}" stroke-width="13" stroke="currentColor"/>
      <path d="${d}" stroke-width="10" stroke="#16232e"/>
      <path d="${d}" stroke-width="1.5" stroke="#f2c676" stroke-dasharray="4 3"/>
    </svg>${name}</button>`;
}

// Draw the same symbols in the palette and on the actual map.
function controlButton(kind:ControlKind,name:string,tip:string){
  return `<button data-control="${kind}" title="${tip}" aria-pressed="${kind==='stop'}">
    <canvas width="96" height="64" aria-hidden="true"></canvas>${name}</button>`;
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
      <button data-action="two-lots" title="Two lots on opposite sides of one marked crosswalk">Two lots</button>
      <button data-action="bus-lab">Bus lab</button>
      <button data-action="avenue-lab">Four-lane lab</button>
      <button data-action="control-lab">Controls lab</button>
      <button data-action="engineering">Road lab</button>
      <button data-action="network">Road network</button>
      <button data-action="crossing-test">Crossing test</button>
      <button data-action="starter">Starter map</button>
      <button data-action="clear">Clear map</button>
      <button data-action="load" title="Open a saved map or the map from an island replay">Load map</button>
      <input hidden type="file" accept=".json,application/json">
      <button data-action="save">Save map</button>
    </div>
    <div class="map-bar">
      <button data-tool="pan">${icon('M2 12h20M12 2v20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3')}Pan</button>
      <button data-tool="roads">${icon('M7 2L3 22M17 2l4 20M12 2v4m0 4v4m0 4v4')}Roads</button>
      <button data-tool="lot">${icon('M3 3h18v18H3zM7 7h10v9H7zM12 16v5')}Lot</button>
      <button data-tool="crossing">${icon('M2 4h20M2 20h20M4 7v10M8 7v10M12 7v10M16 7v10M20 7v10')}Crosswalk</button>
      <button data-tool="controls">Signs &amp; signals</button>
      <button data-tool="bus-stop">Bus stop</button>
      <button data-tool="bus-route">Bus route</button>
      <button data-action="finish-route" hidden>Finish route</button>
      <label id="route-list" hidden>Existing <select id="route-select"><option value="">New route</option></select></label>
      <button data-action="erase-route" hidden>Delete route</button>
      <label id="route-count" hidden>Buses <input id="route-buses" type="number" min="1" max="20" value="1" style="width:3.5em"></label>
      <button data-tool="erase">${icon('M3 14L14 3l7 7-11 11H8l-5-5zM8 9l7 7M10 21h12')}Erase</button>
      <div class="map-history">
        <button data-action="undo" title="Undo (Ctrl+Z)">${icon('M9 4L3 10l6 6M3 10h12a6 6 0 0 1 0 12')}Undo</button>
        <button data-action="redo" title="Redo (Ctrl+Shift+Z)">${icon('M15 4l6 6-6 6M21 10H9a6 6 0 0 0 0 12')}Redo</button>
      </div>
    </div>
    <div class="map-options">
      <div id="street-size" hidden>
        <div class="street-shape" role="group" aria-label="Road pieces">
          ${pieceButton('straight', 'Straight', 'M3 18H57', 'Draw north–south or east–west')}
          ${pieceButton('angled', 'Angled', 'M5 27L55 9', 'Choose any angle')}
          ${pieceButton('diagonal', '45°', 'M16 32L44 4', 'Lock to a diagonal')}
          ${pieceButton('curve', 'Curve', 'M7 29A24 24 0 0 1 53 29', 'Click start, apex and end')}
          ${pieceButton('left', '90° left', 'M43 32A26 26 0 0 0 17 6', 'Sweep left from the starting direction')}
          ${pieceButton('right', '90° right', 'M17 32A26 26 0 0 1 43 6', 'Sweep right from the starting direction')}
        </div>
        <label>Road type <select id="road-lanes"><option value="2">2 lanes · 14 m</option><option value="4">4 lanes · 22 m</option></select></label>
        <label><input id="street-snap" type="checkbox" checked>Snap</label>
        <span id="street-step"></span>
      </div>
      <div id="control-size" hidden>
        <div class="control-shape" role="group" aria-label="Traffic controls">
          ${controlButton('stop','Stop sign','Place a stop sign on an inbound approach')}
          ${controlButton('yield','Yield sign','Place a yield sign on an inbound approach')}
          ${controlButton('signal','Traffic lights','Control all arms of a junction')}
          ${controlButton('pedestrian','Pedestrian signal','Place a pedestrian-actuated signal at an existing marked crosswalk')}
        </div>
        <span id="control-guide"></span>
      </div>
      <div id="lot-size" hidden>
        <label>Frontage (m) <input id="lot-width" type="number" min="6" max="500" step="0.5" value="36" required></label>
        <label>Depth (m) <input id="lot-depth" type="number" min="6" max="500" step="0.5" value="38" required></label>
        <label>Setback (m) <input id="lot-setback" type="number" min="0" max="100" step="0.5" value="0" required></label>
        <label>Parking <select id="lot-parking" title="Auto fits spaces to the lot in parking mode. Each layout includes a driveway.">
          <option value="">Auto</option><option value="none">None</option>
          <option value="single">Single</option><option value="double">Double</option>
          <option value="angled">Angled</option><option value="parallel">Parallel</option>
        </select></label>
        <label><input id="lot-driveway" type="checkbox">Driveway (walking &amp; circuits)</label>
      </div>
    </div>
    <div class="map-canvas">
      <canvas aria-label="Island map. Click to edit, drag to pan and scroll to zoom."></canvas>
      <div id="street-readout" hidden></div>
      <div class="map-zoom">
        <button data-action="district">District</button><button data-action="island">Island</button>
        <button data-action="out" aria-label="Zoom out">−</button><button data-action="in" aria-label="Zoom in">+</button>
      </div>
    </div>
    <div class="map-help">
      <output role="status"></output><span>Drag to pan · Scroll to zoom · Right-click or Esc to cancel</span>
    </div>
    <div class="map-actions">
      <span role="status"></span>
      <button data-action="cancel">Cancel</button>
      <button data-action="apply">Apply &amp; restart</button>
    </div>`;
  document.body.append(dialog);
  const canvas = dialog.querySelector<HTMLCanvasElement>('.map-canvas canvas')!;
  const ctx = canvas.getContext('2d')!;
  const message = dialog.querySelector<HTMLOutputElement>('.map-help output')!;
  const action = (name: string) => dialog.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
  const file = dialog.querySelector<HTMLInputElement>('[type=file]')!;
  const shapes = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-shape]'));
  const snapField = dialog.querySelector<HTMLInputElement>('#street-snap')!;
  const step = dialog.querySelector<HTMLElement>('#street-step')!;
  const readout = dialog.querySelector<HTMLElement>('#street-readout')!;
  const widthField = dialog.querySelector<HTMLInputElement>('#lot-width')!;
  const depthField = dialog.querySelector<HTMLInputElement>('#lot-depth')!;
  const setbackField = dialog.querySelector<HTMLInputElement>('#lot-setback')!;
  const drivewayField = dialog.querySelector<HTMLInputElement>('#lot-driveway')!;
  const controlButtons=Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-control]'));
  let controlKind:ControlKind='stop';
  for(const button of controlButtons){
    const kind=button.dataset.control as ControlKind;
    const ctx=button.querySelector('canvas')!.getContext('2d')!;
    ctx.translate(48,32);ctx.scale(29,29);
    paintControl(ctx,kind,kind==='pedestrian'?'walk':kind==='signal'?'green':undefined,kind==='pedestrian'?'red':undefined);
  }
  const parkingField = dialog.querySelector<HTMLSelectElement>('#lot-parking')!;
  const parkingChoice = () => (parkingField.value || undefined) as Lot['parking'];
  const lotFields = [widthField, depthField, setbackField];
  const tools = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-tool]'));
  const undo: IslandMap[] = [], redo: IslandMap[] = [];
  let draft: IslandMap, network: Network;
  let parkingMode = false, draftLayouts: Layouts | undefined;
  let tool: Tool = 'pan';
  let routeStops:number[]=[];
  let hover: Point | undefined;
  let anchor: Target | undefined, apex: Point | undefined;
  let piece: Piece = 'straight';
  const radius = () => snapField.checked ? snapRadius(zoom) : 0;
  let frame: Rect | undefined;
  let x = 0, z = 0, zoom = 1, scale = 1;
  let loading = 0, connected = false;
  const status = dialog.querySelector<HTMLElement>('.map-actions span')!;
  function updateApply() {
    action('apply').disabled = !connected || !draft?.roads.length;
    status.textContent = connected ? 'Local draft · Apply restarts for everyone.' :
      'Reconnecting… You can keep editing and saving.';
  }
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
    if (tool === 'roads' && anchor) {
      if (piece === 'curve' && !apex) return;
      const change = roadProposal(draft, network, piece, anchor, p, radius(), apex, Number(dialog.querySelector<HTMLSelectElement>('#road-lanes')!.value) as 2|4);
      return { ...change, area: streetArea(change.road), street: change.road };
    }
    if (tool === 'lot' && lotFields.every(f => f.validity.valid)) {
      return lotPreview(draft, p, widthField.valueAsNumber, depthField.valueAsNumber,
        setbackField.valueAsNumber, drivewayField.checked, parkingChoice());
    }
    if(tool==='controls')return controlProposal(draft,network,controlKind,p);
    if (tool === 'bus-stop') {
      let best=Infinity, result:Preview|undefined;
      for(const road of draft.roads){
        const offset=halfMetre(roadStation(road,p)), c=streetPoint(road,offset,0), n=streetPoint(road,offset,1);
        const d=separation(c,p);if(d>=best||d>20)continue;best=d;
        const side=(p.x-c.x)*(n.x-c.x)+(p.z-c.z)*(n.z-c.z)<0?-1:1;
        const stop={id:nextId(draft.busStops??[]),road:road.id,side:side as 1|-1,offset};
        result={map:{...draft,busStops:[...(draft.busStops??[]),stop]},area:busLayout(road,stop).area,label:'Bus stop '+stop.id};
      }
      return result;
    }
    if(tool==='erase'){
      const marker=controlMarkers(draft,network).map(m=>({m,d:separation(m,p)})).sort((a,b)=>a.d-b.d)[0];
      if(marker&&marker.d<=Math.max(3,9/zoom)){
        const m=marker.m;
        return {map:removeControl(draft,m.id),label:'Remove '+controlNames[m.kind],erase:true,
          area:{minX:m.x-3,maxX:m.x+3,minZ:m.z-3,maxZ:m.z+3}};
      }
      const site=busLayouts(draft).find(s=>contains(s.area,p));
      if(site){const id=site.stop.id;
        return {map:{...draft,busStops:draft.busStops!.filter(s=>s.id!==id),busRoutes:(draft.busRoutes??[]).flatMap(r=>{
          const stops=r.stops.filter(s=>s!==id);return stops.length>=2?[{...r,stops}]:[];})},label:'Remove bus stop '+id,area:site.area,erase:true};}
    }
    if (tool === 'crossing' || tool === 'erase') return pickPreview(draft, network, p, tool === 'erase');
  }

  // Preview and commit must agree even when the user clicks without hovering.
  function preview(p: Point) {
    let change: Preview | undefined;
    try { change = proposalAt(p); }
    catch (error) {
      return { map: draft, label: '', warning: reason(error),
        area: { minX: p.x - 1, maxX: p.x + 1, minZ: p.z - 1, maxZ: p.z + 1 } } as Preview;
    }
    if (!change || change.warning) return change;
    try {
      if(change.erase&&(tool==='erase'||tool==='crossing'))change.map=pruneControls(change.map);
      if(!change.map.roads.length)return change;
      change.map = validateMap(change.map);
      const next = compileNetwork(change.map.roads);
      change.network = next;
      if (change.street) {
        const signature = (n: Network['nodes'][number]) => [n.x, n.z, n.kind, n.arms].join(',');
        const existing = new Set(network.nodes.map(signature));
        const added = new Map<string, number>();
        for (const node of next.nodes) {
          if (existing.has(signature(node))) continue;
          const kind = node.arms > 2 ? node.arms + '-way junction' : node.kind;
          added.set(kind, (added.get(kind) ?? 0) + 1);
        }
        for (const [kind, count] of added) {
          change.label += ' · ' + (count === 1 ? kind : kind + ' × ' + count);
        }
      }
    } catch (e) { change.warning = reason(e); }
    return change;
  }

  // Explicit choices are visible while authoring any map. Auto follows the
  // active scenario. Cache the draft's layout through pan and zoom.
  function visibleLayouts(map: IslandMap, network: Network) {
    if (!parkingMode && !map.lots.some(l => l.parking && l.parking !== 'none')) return;
    const layouts = parkingLayouts(map, network);
    if (!parkingMode) for (const lot of map.lots) if (!lot.parking) layouts.delete(lot.id);
    return layouts;
  }

  function lotGuide() {
    const kind = parkingChoice();
    if (kind && kind !== 'none') {
      const [width, depth] = parkingSize[kind];
      return `Minimum ${width} × ${depth} m for ${kind} parking. Driveway included.`;
    }
    return kind === 'none' ? guides.lot : 'Auto fits parking to the lot in parking mode. ' + guides.lot;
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
    const layouts = show ? visibleLayouts(show.map, show.network ?? network) : draftLayouts;
    paint(ctx, show?.map ?? draft, show?.network ?? network, zoom, layouts);
    if(tool==='bus-route'&&routeStops.length){
      const sites=busLayouts(draft);
      ctx.strokeStyle='#f7d16c';ctx.lineWidth=2/zoom;ctx.beginPath();
      routeStops.forEach((id,i)=>{const p=sites.find(s=>s.stop.id===id)!.anchor;i?ctx.lineTo(p.x,p.z):ctx.moveTo(p.x,p.z);});ctx.stroke();
    }
    if (show?.lot && (parkingMode || show.lot.parking)) {
      const site = layouts?.get(show.lot.id);
      show.label += site ? ` · ${site.kind} · ${plural(site.bays.length, 'space')}` : ' · No parking';
    }
    if (proposal) {
      ctx.strokeStyle = warning || proposal.erase ? '#ff927c' : '#72ffcf';
      ctx.fillStyle = ctx.strokeStyle + '36';
      ctx.lineWidth = 2 / zoom;
      ctx.beginPath();
      trace(ctx, proposal.area);
      ctx.fill();
      ctx.stroke();
    }
    const target = tool === 'roads' && !anchor && hover ? streetTarget(network, hover, radius()) : undefined;
    if(tool==='controls'&&(controlKind==='stop'||controlKind==='yield')){
      const dot=Math.max(.65,3/zoom);
      ctx.fillStyle='#69ded5';
      for(const a of controlApproaches(network)){
        ctx.beginPath();ctx.arc(a.position.x,a.position.z,dot,0,2*Math.PI);ctx.fill();
      }
    }
    if (tool === 'roads') {
      paintTargets(ctx, network, zoom, snapField.checked, anchor ?? target, proposal?.span, !!warning,
        apex, anchor && hover && !proposal?.span ? hover : undefined);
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
    const needApex = piece === 'curve' && anchor && !apex;
    const help = target?.arms ? 'Snap to existing junction · Click to start a new branch' :
      target?.road ? `Snap to road ${target.road.id}${target.end ? ' end' : ''}` :
      tool === 'roads' && !anchor && !snapField.checked ? 'Choose a start point. Snap is off.' :
      needApex ? 'Click a point the curve should pass through.' :
      anchor ? 'Choose the road end. Right-click to go back.' : tool === 'lot' ? lotGuide() : guides[tool];
    hint(warning || proposal?.label || help, !!warning);
    readout.hidden = tool !== 'roads' || !proposal?.street;
    if (tool === 'roads') {
      const tasks = piece === 'curve' ? ['Start', 'Apex', 'End'] : ['Start', 'End'];
      step.replaceChildren(...tasks.map((name, i) => {
        const s = document.createElement('span');
        s.className = i === (apex ? 2 : anchor ? 1 : 0) ? 'current' : '';
        s.textContent = (i + 1) + ' ' + name;
        return s;
      }));
      if (proposal?.street && proposal.span) {
        const { street, span } = proposal;
        const info = [Number(span.length.toFixed(1)) + ' m'];
        if (street.path) {
          const { radius, sweep } = pathMetrics(street.path);
          const { start, end } = street.path;
          if (sweep) {
            info.push('R ' + Number(radius.toFixed(1)) + ' m', Number(Math.abs(sweep * 180 / Math.PI).toFixed(1)) + '°');
            if (!warning) {
              const conflicts = bendConflicts(street);
              info.push(conflicts.length ? 'Lane conflict · ' + conflicts.join(', ') : 'All five clear at lane centre');
            }
          } else {
            const direction = Math.atan2(end.z - start.z, end.x - start.x) * 180 / Math.PI;
            info.push(Number(((direction + 360) % 360).toFixed(1)) + '°');
          }
        }
        readout.classList.toggle('caution', !!warning || info.some(s => s.startsWith('Lane conflict')));
        readout.textContent = info.join(' · ');
      }
    }
  }

  function resetStreet() { anchor = apex = undefined; }
  function shape(value: Piece) {
    piece = value;
    for (const button of shapes) button.setAttribute('aria-pressed', String(button.dataset.shape === piece));
    resetStreet();
    draw();
  }
  for (const button of shapes) button.onclick = () => shape(button.dataset.shape as Piece);
  snapField.onchange = draw;
  dialog.querySelector<HTMLSelectElement>('#road-lanes')!.onchange=()=>{resetStreet();draw();};
  parkingField.onchange = draw;
  const controlGuide=()=>{
    dialog.querySelector('#control-guide')!.textContent=controlKind==='signal'?'Click a junction centre. Controls all inbound arms.':
      controlKind==='pedestrian'?'Click existing crosswalk stripes. Sims request WALK.':'Click the inbound arm near the turquoise marker.';
    draw();
  };
  for(const button of controlButtons)button.onclick=()=>{
    controlKind=button.dataset.control as ControlKind;
    for(const item of controlButtons)item.setAttribute('aria-pressed',String(item===button));
    hover=undefined;
    controlGuide();
  };

  function choose(value: Tool) {
    if(tool!==value)routeStops=[];
    tool = value;
    action("finish-route").hidden=action("erase-route").hidden=dialog.querySelector<HTMLElement>("#route-count")!.hidden=dialog.querySelector<HTMLElement>("#route-list")!.hidden=value!=="bus-route";
    resetStreet();
    hover = undefined;
    canvas.style.cursor = value === 'pan' ? 'grab' : 'crosshair';
    for (const button of tools) button.setAttribute('aria-pressed', String(button.dataset.tool === value));
    dialog.querySelector<HTMLElement>('#street-size')!.hidden = value !== 'roads';
    dialog.querySelector<HTMLElement>('#lot-size')!.hidden = value !== 'lot';
    dialog.querySelector<HTMLElement>('#control-size')!.hidden = value !== 'controls';
    if(value==='controls')controlGuide();
    draw();
  }
  for (const button of tools) button.onclick = () => choose(button.dataset.tool as Tool);

  function update(map: IslandMap) {
    draft = map;
    network = compileNetwork(draft.roads);
    draftLayouts = visibleLayouts(draft, network);
    const routes=dialog.querySelector<HTMLSelectElement>('#route-select')!;
    routes.replaceChildren(new Option('New route',''),...(draft.busRoutes??[]).map(r=>new Option('Route '+r.id+' · '+r.stops.length+' stops · '+r.buses+' buses',String(r.id))));
    routeStops=[];
    dialog.querySelector('#map-count')!.textContent = mapSummary(map, network);
    action('save').disabled = !draft.roads.length;
    updateApply();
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
    commit(editableMap(validateMap(map)));
    district();
  }
  action('clear').onclick = () => {
    loading++;
    commit({ version: 1, roads: [], lots: [] });
    choose('roads');
    district();
  };
  action('two-lots').onclick = () => {
    preset(twoLotMap());
    hint('Apply keeps your population. For a quieter test, set 24 walkers in Scenario (G).');
  };
  action('bus-lab').onclick=()=>preset(busLabMap());
  action('avenue-lab').onclick=()=>preset(avenueLabMap());
  action('control-lab').onclick=()=>preset(controlLabMap());
  const routeSelect=dialog.querySelector<HTMLSelectElement>('#route-select')!;
  routeSelect.onchange=()=>{
    const route=draft.busRoutes?.find(r=>String(r.id)===routeSelect.value);
    routeStops=route?[...route.stops]:[];
    if(route)dialog.querySelector<HTMLInputElement>('#route-buses')!.value=String(route.buses);
    draw();
  };
  action('finish-route').onclick=()=>{
    if(routeStops.length<2)return hint('Choose at least two distinct stops.',true);
    const buses=dialog.querySelector<HTMLInputElement>('#route-buses')!;
    if(!buses.reportValidity())return;
    try{const id=Number(routeSelect.value)||nextId(draft.busRoutes??[]);const map=validateMap({...draft,busRoutes:[...(draft.busRoutes??[]).filter(r=>r.id!==id),{id,stops:[...routeStops],buses:buses.valueAsNumber}]});routeStops=[];commit(map);}
    catch(e){hint(reason(e),true);}
  };
  action('erase-route').onclick=()=>{
    const route=draft.busRoutes?.find(r=>String(r.id)===routeSelect.value);
    if(!route)return hint('Select an existing route to delete.',true);
    routeStops=[];commit({...draft,busRoutes:draft.busRoutes!.filter(r=>r!==route)});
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
      const limit = 1024 * 1024;
      if (selected.size > 8 * limit) throw new Error('Choose a map up to 1 MiB or an island replay up to 8 MiB.');
      const text = await selected.text();
      if (token !== loading) return;
      const data = JSON.parse(text);
      // Reuse only the geometry. Commands, performance data and simulation
      // settings from a recording never reach the server via Apply.
      const replay = data?.version === 2 && data.scenario?.layout === 'island';
      const input = replay ? data.scenario.map : data;
      if (selected.size > limit && (!replay || new Blob([JSON.stringify(input)]).size > limit)) {
        throw new Error('Choose a map no larger than 1 MiB.');
      }
      commit(editableMap(validateMap(input)));
      district();
      hint(replay ? 'Replay map loaded. Apply starts a fresh run with the current seed and population.'
        : 'Map loaded into the draft. Apply to run it on the server.');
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
    if(tool==='bus-route'){
      const site=busLayouts(draft).find(s=>contains(s.area,p));
      if(!site)return hint('Click a bus bay or shelter.',true);
      const id=site.stop.id;if(routeStops.includes(id))routeStops=routeStops.filter(s=>s!==id);else routeStops.push(id);
      draw();return hint('Route stops: '+routeStops.join(' → ')+' · Finish route to save.');
    }
    if (tool === 'roads') {
      if (!anchor) {
        if (!contains(bounds, p)) return hint('Choose a point inside the island.', true);
        anchor = streetTarget(network, p, radius());
        hover = undefined;
        return draw();
      }
      if (piece === 'curve' && !apex) {
        if (!contains(bounds, p) || separation(p, anchor.point) < 2) return hint('Choose a separate apex on the island.', true);
        apex = { x: halfMetre(p.x), z: halfMetre(p.z) };
        hover = undefined;
        return draw();
      }
    }
    if (tool === 'lot' && !lotFields.every(f => f.reportValidity())) return;
    const proposal = preview(p);
    if (!proposal) return hint(guides[tool], true);
    if (proposal.warning) return hint(proposal.warning, true);
    commit(proposal.map);
    if (!draft.roads.length) hint('Draw a road to start a new map, or undo to restore the previous road.');
  }
  function cancel() {
    if (!apex) return choose(anchor ? tool : 'pan');
    apex = undefined;
    hover = undefined;
    draw();
  }
  // Repeated Esc can produce a non-cancelable native close request.
  // Consume each editing step before the browser tries to close the draft.
  window.addEventListener('keydown', event => {
    if (dialog.open && event.key === 'Escape' && (dialog.inert || tool !== 'pan')) {
      event.preventDefault();
      if (!event.repeat && !dialog.inert) cancel();
    }
  });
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
    open(map: IslandMap, parking = false) {
      submitting(false);
      parkingMode = parking;
      undo.length = redo.length = 0;
      tool = 'pan';
      shape('straight');
      dialog.showModal();
      update(editableMap(validateMap(map)));
      resize();
      district();
    },
    setConnected(online: boolean) {
      connected = online;
      if (!online && dialog.inert) {
        submitting(false);
        hint('Connection lost during Apply. Check the live map or try Apply again once connected.', true);
      }
      updateApply();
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
function paint(ctx: CanvasRenderingContext2D, map: IslandMap, network: Network, zoom: number, layouts?: Layouts) {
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
  if(map.busStops?.length)network=busNetwork(map,{...network,sidewalks:[...network.sidewalks],kerbs:[...network.kerbs],surfaces:[...network.surfaces]});
  band(network.sidewalks, '#70858d');
  band(network.surfaces, '#152531');
  band(network.kerbs, '#b0bfc2');
  band(network.dashes, '#edc177');
  band(network.laneDashes, '#d7dfdf');
  band(network.stopLines, '#d7e5e5');
  for (const crossing of network.crossings) band(crossing.stripes, '#d7e5e5');
  for(const site of busLayouts(map)){
    box(site.shelter,'#3e7779','#73e7d2');for(const b of site.benches)box(b,'#d2b88c');
    ctx.fillStyle='#e8f9ef';ctx.font=`bold ${Math.max(11/zoom,2)}px monospace`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('B'+site.stop.id,site.anchor.x,site.anchor.z);
  }
  for (const road of map.roads) {
    for (const lot of map.lots.filter(l => l.road === road.id)) {
      const site = layouts?.get(lot.id);
      const { footprint, pad, threshold, walk, drive } = site?.frontage ?? lotGeometry(road, lot);
      box(footprint, '#214d4b', '#548984');
      if (site) {
        for (const area of site.pavement) box(area, area === drive ? '#526d7b' : '#304350');
        for (const bay of site.bays) box(bay.area, '#1b3445', '#b2cdd5');
      } else if (drive) box(drive, '#53676f');
      box(walk, '#a2bec2');
      box(pad, '#456373', '#7293a1');
      box(threshold, '#b2fce0');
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
  for(const m of controlMarkers(map,network)){
    if(m.line)box(m.line,'#f0e9d0');
    ctx.save();ctx.translate(m.x,m.z);ctx.scale(Math.max(1.6,9/zoom),Math.max(1.6,9/zoom));
    paintControl(ctx,m.kind);ctx.restore();
  }
}

// All markers stay the same size in screen pixels, even at island scale.
function paintTargets(ctx: CanvasRenderingContext2D, network: Network, zoom: number, snap: boolean,
                      target?: Target, span?: Span, invalid = false, apex?: Point, cursor?: Point) {
  const colour = invalid ? '#ff927c' : '#72ffcf';
  function mark(p: Point, r: number, edge: string, fill: string) {
    ctx.lineWidth = 1.8 / zoom;
    ctx.strokeStyle = edge;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(p.x, p.z, r / zoom, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
  if (snap) for (const { road, openStart, openEnd } of network.passages) {
    const half = road.length / 2;
    if (openStart) mark(streetPoint(road, -half, 0), 4, '#90d8df', '#13333c');
    if (openEnd) mark(streetPoint(road, half, 0), 4, '#90d8df', '#13333c');
  }
  if (snap) for (const node of network.nodes) mark(node, 4, '#ffce81', '#543f25');
  if (target && (apex || cursor)) {
    ctx.setLineDash([5 / zoom, 4 / zoom]);
    ctx.lineWidth = 1.5 / zoom;
    ctx.strokeStyle = invalid ? '#ff927c' : '#e9f4ffc9';
    ctx.beginPath();
    ctx.moveTo(target.point.x, target.point.z);
    if (apex) ctx.lineTo(apex.x, apex.z);
    const last = span?.finish.point ?? cursor;
    if (last) ctx.lineTo(last.x, last.z);
    ctx.stroke();
    ctx.setLineDash([]);
    if (apex) mark(apex, 5, '#112c37', '#ffe0ad');
    if (cursor) mark(cursor, 4, '#122730', colour);
  }
  for (const hit of span ? [span.start, span.finish] : target ? [target] : []) {
    if ((hit.road || hit.arms) && snap) mark(hit.point, 10, colour, '#142a34bb');
    mark(hit.point, 5, '#122730', hit.road || hit.arms ? colour : '#ffe0ad');
  }
}
