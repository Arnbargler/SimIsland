import {
  bounds, crossingTestMap, crossingWidth, districtBounds, halfStreet, lotGeometry, roadGeometry, starterMap, validateMap,
  type IslandMap, type Lot, type Road,
} from './map.js';
import type { Point, Rect } from './world.js';

const guides = {
  pan: 'Drag to pan. Choose a tool to change the map.',
  street: 'Click a start and end point for a straight street (40–800 m).',
  lot: 'Click beside a street to place a lot facing the sidewalk.',
  crossing: 'Click on a street to move its crosswalk.',
  erase: 'Click a lot or street to remove it. Removing a street also removes its lots.',
};
type Tool = keyof typeof guides;
type Preview = { map: IslandMap; label: string; area: Rect; erase?: boolean };
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const snap = (n: number) => 2 * Math.round(n / 2);
function nextId(items: { id: number }[]) {
  let id = 1;
  while (items.some(item => item.id === id)) id++;
  return id;
}
const contains = (r: Rect, p: Point) => p.x >= r.minX && p.x <= r.maxX && p.z >= r.minZ && p.z <= r.maxZ;
const reason = (e: unknown) => e instanceof Error ? e.message : 'Invalid map.';

function streetPreview(map: IslandMap, from: Point, to: Point): Preview {
  const dx = snap(to.x) - from.x, dz = snap(to.z) - from.z;
  const axis = Math.abs(dx) >= Math.abs(dz) ? 'x' : 'z';
  const length = Math.abs(axis === 'x' ? dx : dz);
  const road: Road = { id: nextId(map.roads), axis, length, crossing: 0,
    x: from.x + (axis === 'x' ? dx / 2 : 0), z: from.z + (axis === 'z' ? dz / 2 : 0) };
  return { map: { ...map, roads: [...map.roads, road] }, area: roadGeometry(road).footprint,
    label: `Street · ${length} m · Click to finish` };
}

function lotPreview(map: IslandMap, p: Point, width: number, depth: number): Preview | undefined {
  let nearest: Lot | undefined, distance = Infinity;
  for (const road of map.roads) {
    const delta = p[road.axis] - road[road.axis];
    const normal = road.axis === 'x' ? p.z - road.z : p.x - road.x;
    const side = normal < 0 ? -1 : 1;
    const end = Math.floor((road.length - width) / 2);
    const along = clamp(Math.round(delta), -end, end);
    const d = Math.hypot(delta - along, Math.abs(normal) - halfStreet - depth / 2);
    if (d >= distance || d > Math.hypot(width, depth) / 2 + 5) continue;
    distance = d;
    // Magnetise adjacent frontages. Never displace an existing lot.
    let offset = along, best = 6;
    for (const lot of map.lots) {
      if (lot.road !== road.id || lot.side !== side) continue;
      for (const sign of [-1, 1]) {
        const edge = lot.offset + sign * Math.ceil((lot.width + width) / 2);
        if (Math.abs(edge) <= end && Math.abs(edge - along) < best) {
          best = Math.abs(edge - along);
          offset = edge;
        }
      }
    }
    nearest = { id: nextId(map.lots), road: road.id, width, depth, side, offset };
  }
  if (!nearest) return;
  const road = map.roads.find(r => r.id === nearest.road)!;
  return { map: { ...map, lots: [...map.lots, nearest] }, area: lotGeometry(road, nearest).footprint,
    label: `${width} × ${depth} m lot · Street ${road.id}` };
}

function pickPreview(map: IslandMap, p: Point, erase: boolean): Preview | undefined {
  for (const road of map.roads) {
    const area = roadGeometry(road).footprint;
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
      const crossing = clamp(Math.round(p[road.axis] - road[road.axis]), -end, end);
      const moved = { ...road, crossing };
      return { area: roadGeometry(moved).crossing, label: `Street ${road.id} · Crosswalk offset ${crossing} m`,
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
      <h2 id="map-title">Map editor</h2><small id="map-count"></small>
      <button data-action="starter">Starter map</button>
      <button data-action="crossing-test">Crossing test</button>
      <button data-action="load">Load map</button>
      <input hidden type="file" accept=".json,application/json">
      <button data-action="save">Save map</button>
    </div>
    <div class="map-bar">
      <button data-tool="pan">${icon('M2 12h20M12 2v20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3')}Pan</button>
      <button data-tool="street">${icon('M7 2L3 22M17 2l4 20M12 2v4m0 4v4m0 4v4')}Street</button>
      <button data-tool="lot">${icon('M3 3h18v18H3zM7 7h10v9H7zM12 16v5')}Lot</button>
      <button data-tool="crossing">${icon('M2 4h20M2 20h20M4 7v10M8 7v10M12 7v10M16 7v10M20 7v10')}Crosswalk</button>
      <button data-tool="erase">${icon('M3 14L14 3l7 7-11 11H8l-5-5zM8 9l7 7M10 21h12')}Erase</button>
      <div id="lot-size" hidden>
        <label>Frontage <input id="lot-width" type="number" min="18" max="60" value="36" required></label>
        <label>Depth <input id="lot-depth" type="number" min="18" max="60" value="38" required></label> m
      </div>
      <div class="map-history">
        <button data-action="undo" title="Undo (Ctrl+Z)">${icon('M9 4L3 10l6 6M3 10h12a6 6 0 0 1 0 12')}Undo</button>
        <button data-action="redo" title="Redo (Ctrl+Shift+Z)">${icon('M15 4l6 6-6 6M21 10H9a6 6 0 0 0 0 12')}Redo</button>
      </div>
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
      <span>Local draft · Applying starts a new run for everyone.</span>
      <button data-action="cancel">Cancel</button>
      <button data-action="apply">Apply &amp; restart</button>
    </div>`;
  document.body.append(dialog);
  const canvas = dialog.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  const message = dialog.querySelector('output')!;
  const action = (name: string) => dialog.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
  const file = dialog.querySelector<HTMLInputElement>('[type=file]')!;
  const widthField = dialog.querySelector<HTMLInputElement>('#lot-width')!;
  const depthField = dialog.querySelector<HTMLInputElement>('#lot-depth')!;
  const tools = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-tool]'));
  const undo: IslandMap[] = [], redo: IslandMap[] = [];
  let draft: IslandMap;
  let tool: Tool = 'pan';
  let anchor: Point | undefined, hover: Point | undefined;
  let x = 0, z = 0, zoom = 1, scale = 1;
  let loading = 0;
  const w = () => canvas.clientWidth, h = () => canvas.clientHeight;
  function hint(text: string, error = false) {
    if (message.textContent !== text) message.textContent = text;
    message.classList.toggle('error', error);
  }

  function fit(area: Rect) {
    x = (area.minX + area.maxX) / 2;
    z = (area.minZ + area.maxZ) / 2;
    zoom = Math.min(w() / (area.maxX - area.minX + 60), h() / (area.maxZ - area.minZ + 60));
    hover = undefined;
    draw();
  }
  function district() { fit(draft.roads.length ? districtBounds(draft) : bounds); }
  function changeZoom(factor: number, at = { x, z }) {
    const next = clamp(zoom * factor, Math.min(w(), h()) / 1060, 30);
    x = clamp(at.x + (x - at.x) * zoom / next, bounds.minX, bounds.maxX);
    z = clamp(at.z + (z - at.z) * zoom / next, bounds.minZ, bounds.maxZ);
    zoom = next;
    draw();
  }

  function preview(p: Point): Preview | undefined {
    if (tool === 'street' && anchor) return streetPreview(draft, anchor, p);
    if (tool === 'lot' && widthField.validity.valid && depthField.validity.valid) {
      return lotPreview(draft, p, widthField.valueAsNumber, depthField.valueAsNumber);
    }
    if (tool === 'crossing' || tool === 'erase') return pickPreview(draft, p, tool === 'erase');
  }

  function draw() {
    if (!dialog.open || !w() || !h()) return;
    const proposal = hover && preview(hover);
    let warning = '';
    if (proposal?.map.roads.length) {
      try { validateMap(proposal.map); } catch (e) { warning = reason(e); }
    }
    const show = proposal && !proposal.erase && !warning ? proposal.map : draft;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w(), h());
    ctx.save();
    ctx.translate(w() / 2 - x * zoom, h() / 2 - z * zoom);
    ctx.scale(zoom, zoom);
    paint(ctx, show, zoom);
    if (proposal) {
      const { minX, minZ, maxX, maxZ } = proposal.area;
      ctx.strokeStyle = warning || proposal.erase ? '#ff927c' : '#72ffcf';
      ctx.fillStyle = ctx.strokeStyle + '36';
      ctx.lineWidth = 2 / zoom;
      ctx.fillRect(minX, minZ, maxX - minX, maxZ - minZ);
      ctx.strokeRect(minX, minZ, maxX - minX, maxZ - minZ);
    }
    const point = anchor ?? (hover && { x: snap(hover.x), z: snap(hover.z) });
    if (tool === 'street' && point) {
      ctx.fillStyle = '#ffe0ad';
      ctx.beginPath();
      ctx.arc(point.x, point.z, 5 / zoom, 0, Math.PI * 2);
      ctx.fill();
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
    hint(warning || proposal?.label || (anchor ? 'Click an end point. Esc cancels this street.' : guides[tool]), !!warning);
  }

  function choose(value: Tool) {
    tool = value;
    anchor = hover = undefined;
    canvas.style.cursor = value === 'pan' ? 'grab' : 'crosshair';
    for (const button of tools) button.setAttribute('aria-pressed', String(button.dataset.tool === value));
    dialog.querySelector<HTMLElement>('#lot-size')!.hidden = value !== 'lot';
    draw();
  }
  for (const button of tools) button.onclick = () => choose(button.dataset.tool as Tool);

  function update(map: IslandMap) {
    draft = map;
    const { roads, lots } = draft;
    dialog.querySelector('#map-count')!.textContent =
      `1 km² · ${roads.length} street${roads.length === 1 ? '' : 's'} · ${lots.length} lot${lots.length === 1 ? '' : 's'}`;
    action('apply').disabled = action('save').disabled = !roads.length;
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
  action('starter').onclick = () => preset(starterMap());
  action('crossing-test').onclick = () => preset(crossingTestMap());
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
    if (tool === 'street' && !anchor) {
      if (!contains(bounds, p)) return hint('Choose a point inside the island.', true);
      anchor = { x: snap(p.x), z: snap(p.z) };
      hover = undefined;
      return draw();
    }
    if (tool === 'lot' && (!widthField.reportValidity() || !depthField.reportValidity())) return;
    const proposal = preview(p);
    if (!proposal) return hint(guides[tool], true);
    try {
      commit(proposal.map.roads.length ? validateMap(proposal.map) : proposal.map);
      if (!draft.roads.length) hint('Draw a street to start a new map, or undo to restore the previous street.');
    } catch (e) { hint(reason(e), true); }
  }
  function cancel() { choose(anchor ? tool : 'pan'); }
  dialog.addEventListener('cancel', event => {
    if (dialog.inert) return event.preventDefault();
    if (anchor || tool !== 'pan') { event.preventDefault(); cancel(); }
  });
  dialog.addEventListener('keydown', event => {
    if (dialog.inert || event.target instanceof HTMLInputElement) return;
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
    draw();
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

// Paint in world metres using the same footprints as collision and navigation.
function paint(ctx: CanvasRenderingContext2D, map: IslandMap, zoom: number) {
  const box = (r: Rect, color: string, edge?: string) => {
    const w = r.maxX - r.minX, h = r.maxZ - r.minZ;
    ctx.fillStyle = color;
    ctx.fillRect(r.minX, r.minZ, w, h);
    if (edge) {
      ctx.strokeStyle = edge;
      ctx.lineWidth = 1 / zoom;
      ctx.strokeRect(r.minX, r.minZ, w, h);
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
  for (const road of map.roads) {
    const { footprint, surface, crossing, stripes } = roadGeometry(road);
    box(footprint, '#70858d');
    box(surface, '#152531');
    ctx.save();
    ctx.translate(road.x, road.z);
    if (road.axis === 'z') ctx.rotate(Math.PI / 2);
    ctx.strokeStyle = '#edc177';
    ctx.lineWidth = Math.max(.25, 1 / zoom);
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(-road.length / 2, 0);
    ctx.lineTo(road.length / 2, 0);
    ctx.stroke();
    ctx.restore();
    box(crossing, '#152531');
    for (const stripe of stripes) box(stripe, '#d7e5e5');
    for (const lot of map.lots.filter(l => l.road === road.id)) {
      const { footprint, pad, access } = lotGeometry(road, lot);
      box(footprint, '#214d4b', '#548984');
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
