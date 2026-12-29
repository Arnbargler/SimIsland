import { createEditor, mapSummary } from './editor.js';
import { engineeringMap } from './map.js';
import { createScene } from './scene.js';
import { decodePose } from './poses.js';
import { BrowserMeter } from './telemetry.js';
import { HZ, PROGRESS_METRES, STALL_TICKS, type ServerMessage, type Stats } from './protocol.js';
import type { Point } from './world.js';

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const input = (id: string) => el(id) as HTMLInputElement;
const dialog = el('options') as HTMLDialogElement;
const layout = el('layout') as HTMLSelectElement;
const travel = el('travel') as HTMLSelectElement;
const fmt = new Intl.NumberFormat('en-US');
function show(id: string, value: string | number) {
  const element = el(id);
  if (element.textContent !== String(value)) element.textContent = String(value);
}
const coords = (x: number, z: number) => `${x.toFixed(1)}, ${z.toFixed(1)}`;
const wait = (ticks: number) => (ticks / HZ).toFixed(2) + ' s';
let prompt = '';

let scene: ReturnType<typeof createScene> | undefined;
let socket: WebSocket;
let runId = 0, selected = 1, arrival = 0, hintTimer = 0;
let paused = false;
let lotTrips = false, waiting = 0, visiting = 0, stalled = 0;
let current: ReturnType<typeof decodePose> | undefined;
let previous: typeof current;
let display: Float32Array = new Float32Array(0);
let route: Point[] = [];
let meter = new BrowserMeter();
let islandMap = engineeringMap();
let activeLayout = 'island';
let seed = 42, population = 1000;
const editor = createEditor(map => {
  if (socket.readyState !== WebSocket.OPEN) return editor.setConnected(false);
  socket.send(JSON.stringify({ type: 'applyMap', map }));
});

function hint(message: string, error = false) {
  window.clearTimeout(hintTimer);
  show('hint', message);
  el('hint').classList.toggle('error', error);
  if (socket.readyState === WebSocket.OPEN && message !== prompt) {
    hintTimer = window.setTimeout(() => hint(prompt), 3500);
  }
}

function send(type: string, data = {}) {
  if (socket.readyState === WebSocket.OPEN && runId) {
    socket.send(JSON.stringify({ type, runId, ...data }));
  }
}

function select(entity: number, zoom = false) {
  if (!current || entity < 1 || entity > current.blocked.length) return;
  input('entity').value = String(entity);
  if (selected !== entity) {
    selected = entity;
    route = [];
    waiting = visiting = stalled = 0;
    el('goal').title = '';
    show('goal', '—');
    show('trips', '—');
    status();
    updateInspector(current);
    send('select', { entity });
  }
  if (zoom) scene?.focus({ x: current.positions[entity * 2 - 2], z: current.positions[entity * 2 - 1] });
}

function move(point: Point | null) {
  if (!point) return hint('Choose open ground inside the boundary.', true);
  send('move', { entity: selected, point });
  if (paused) hint('Destination queued. Step or resume to apply it.');
}

function overlays() {
  scene?.overlays(input('path').checked, input('collision').checked);
}

function status() {
  el('status').classList.toggle('visiting', visiting > 0);
  el('status').classList.toggle('stalled', stalled > 0);
  show('status', visiting ? 'Visiting ' + wait(visiting) :
    stalled ? 'Stalled ' + wait(stalled) :
    paused ? 'Paused' : waiting ? 'Waiting ' + wait(waiting) : lotTrips ? 'Walking' : 'Moving');
}

function setPaused(value: boolean) {
  if (paused !== value) meter.pauseChanged();
  paused = value;
  previous = undefined;
  show('pause', paused ? 'Resume' : 'Pause');
  button('step').disabled = !paused;
  show('connection', paused ? 'Paused' : 'Live');
  status();
}

el('find').onsubmit = event => {
  event.preventDefault();
  input('entity').blur();
  select(input('entity').valueAsNumber, true);
};
show('stall-label', `Stalled ≥${STALL_TICKS / HZ} s`);
el('stall-label').title = `Less than ${PROGRESS_METRES} m of forward progress in ${STALL_TICKS / HZ} seconds. Visits excluded.`;
button('pause').onclick = () => send(paused ? 'resume' : 'pause');
button('step').onclick = () => send('step');
button('export').onclick = () => send('export');
button('fit').onclick = () => scene?.reset();
button('island').onclick = () => scene?.island();
button('edit').onclick = () => editor.open(islandMap);
input('path').onchange = input('collision').onchange = overlays;
function travelOptions() {
  el('travel-setting').hidden = layout.value !== 'island' || islandMap.lots.length < 2;
}
layout.onchange = travelOptions;
button('settings').onclick = () => {
  layout.value = activeLayout;
  travel.value = lotTrips || activeLayout !== 'island' ? 'lots' : 'free';
  travelOptions();
  input('seed').value = String(seed);
  input('population').value = String(population);
  dialog.showModal();
};
button('cancel').onclick = () => dialog.close();
el('configure').onsubmit = event => {
  event.preventDefault();
  send('reset', { scenario: { version: 2, layout: layout.value,
    map: layout.value === 'island' ? islandMap : undefined,
    travel: layout.value === 'island' ? (islandMap.lots.length >= 2 ? travel.value : 'free') : undefined,
    seed: input('seed').valueAsNumber, count: input('population').valueAsNumber } });
  dialog.close();
};
button('toggle').onclick = () => {
  const panel = el('performance');
  panel.hidden = !panel.hidden;
  el('stall-stats').hidden = panel.hidden;
  button('toggle').setAttribute('aria-pressed', String(!panel.hidden));
};
window.addEventListener('keydown', e => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || dialog.open || editor.isOpen() ||
      (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox')) return;
  if (e.key.toLowerCase() === 'b') button('toggle').click();
  if (e.key.toLowerCase() === 'e') button('edit').click();
  if (e.key.toLowerCase() === 'g') button('settings').click();
  if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    button('pause').click();
  }
  if (e.key === '.') button('step').click();
});

function delay(id: string, entity: number, ticks: number) {
  const link = button(id);
  link.disabled = !entity;
  link.onclick = entity ? () => select(entity, true) : null;
  show(id, entity ? `#${entity} · ${wait(ticks)}` : '—');
}

function stats(s: Stats) {
  show('hz', s.hz.toFixed(1));
  show('published', s.sentHz.toFixed(1));
  show('cost', `${s.meanMs.toFixed(2)} / ${s.p99Ms.toFixed(2)} ms`);
  show('late', fmt.format(s.late));
  const p = s.pedestrians;
  show('moving', fmt.format(p?.walking ?? s.moving));
  show('blocked', fmt.format(s.blocked));
  show('completed', fmt.format(p?.arrivals ?? s.completed));
  show('arrivals', fmt.format(s.distinctArrivals));
  el('pedestrian-stats').hidden = !p;
  el('unreachable-row').hidden = !p?.unreachableLots;
  if (p) {
    show('visiting', fmt.format(p.visiting));
    show('off-pavement', fmt.format(p.offPavement));
    show('crossings', fmt.format(p.crossings));
    show('unmarked', fmt.format(p.unmarkedCrossings));
    show('unreachable', fmt.format(p.unreachableLots));
  }
  show('rss', Math.round(s.rssMiB) + ' MiB');
  show('clients', s.clients + (s.clients === 1 ? ' client' : ' clients'));
  delay('longest', s.longestWaitId, s.longestWaitTicks);
  const progress = p?.progress;
  el('delays').classList.toggle('tracking', !!progress);
  if (progress) {
    show('stalled', fmt.format(progress.stalled));
    el('stalled').classList.toggle('active', progress.stalled > 0);
    show('current-place', progress.longestStallLocation);
    show('peak-place', progress.peakStallLocation);
    delay('current-stall', progress.longestStallId, progress.longestStallTicks);
    delay('peak-stall', progress.peakStallId, progress.peakStallTicks);
  }
  el('navigation').title = `Initial routes ${s.initialRoutesMs} ms · ${s.jobs} redirects · last wait ${s.lastWaitMs} ms`;
  el('network').title = `${s.clients} connected`;
  el('simulation').title = `Step p95 ${s.p95Ms} ms · peak lag ${s.maxLagMs} ms`;
  el('generation').title = `Compiled in ${s.generationMs} ms`;
}

function pose(data: ArrayBuffer) {
  const frame = decodePose(data);
  if (!scene || frame.runId !== runId) return;
  arrival = performance.now();
  meter.packet(data.byteLength, frame.tick, paused);
  previous = paused ? undefined : current;
  current = frame;
  updateInspector(frame);
  show('tick', fmt.format(frame.tick));
  button('focus').disabled = false;
}

function updateInspector(frame: ReturnType<typeof decodePose>) {
  const i = selected - 1;
  const blocker = frame.blocked[i];
  show('position', coords(frame.positions[i * 2], frame.positions[i * 2 + 1]));
  show('blocker', blocker === -1 ? 'Wall' : blocker > 0 ? '#' + blocker : '—');
}

function frame(now: number) {
  if (scene && current) {
    if (previous && current.tick > previous.tick) {
      const t = Math.min(1, Math.max(0, now - arrival) * HZ / (1000 * (current.tick - previous.tick)));
      for (let i = 0; i < display.length; i++) {
        display[i] = previous.positions[i] + (current.positions[i] - previous.positions[i]) * t;
      }
    } else display.set(current.positions);
    scene.render(display, current.blocked, selected, route);
    meter.frame(now);
  }
  requestAnimationFrame(frame);
}

// Sample independently from render callbacks to retain slow or hidden frames.
setInterval(() => {
  if (!current) return;
  const s = meter.sample(current.tick, paused);
  if (!s) return;
  show('fps', Math.round(s.fps));
  show('received', s.receivedHz.toFixed(1));
  show('gap', s.maxGapMs.toFixed(1) + ' ms');
}, 100);

function receive(message: ServerMessage) {
  switch (message.type) {
    case 'init': {
      runId = message.runId;
      const { count, map } = message.scenario;
      lotTrips = message.scenario.travel === 'lots' && !!map && map.lots.length >= 2;
      prompt = lotTrips ? 'Click a dot to see its route · Double-click to zoom · Drag to pan' :
        'Click a shape, then its destination · Scroll to zoom · Drag to pan';
      seed = message.scenario.seed;
      population = count;
      if (map) islandMap = map;
      // Reconnects and other clients' restarts refresh the live view only.
      // Only the submitting browser gets this acknowledgement.
      editor.setConnected(true);
      if (message.mapApplied) editor.close();
      button('island').hidden = !map;
      show('fit', map ? 'District' : 'Fit view');
      const { minX, maxX, minZ, maxZ } = message.world.bounds;
      meter = new BrowserMeter();
      current = previous = undefined;
      selected = 1;
      waiting = visiting = stalled = 0;
      route = [];
      display = new Float32Array(2 * count);
      input('entity').value = '1';
      input('entity').max = String(count);
      input('population').value = String(count);
      input('seed').value = String(seed);
      layout.value = activeLayout = message.scenario.layout;
      dialog.close();
      scene?.dispose();
      try {
        scene = createScene(el('board'), message.world, count, select, lotTrips ? undefined : move);
      } catch (error) {
        scene = undefined;
        console.error(error);
        show('hint', 'Could not start WebGL 2. Check browser hardware acceleration.');
        return;
      }
      overlays();
      show('title', lotTrips ? 'Pedestrian traffic' : map ? 'Island district' : layout.selectedOptions[0].text);
      show('inspector', lotTrips ? 'Pedestrian' : 'Shape inspector');
      show('entity-label', lotTrips ? 'Walker ID' : 'Shape ID');
      el('activity').classList.toggle('lot-trips', lotTrips);
      el('pedestrian-stats').hidden = !lotTrips;
      el('unreachable-row').hidden = true;
      show('moving-label', lotTrips ? 'Walking' : 'Moving');
      show('arrivals-label', lotTrips ? 'Walkers with arrivals' : 'Shapes with arrivals');
      show('completed-label', lotTrips ? 'Lot arrivals' : 'All completed trips');
      const size = map ? mapSummary(map) : `${maxX - minX} × ${maxZ - minZ} m`;
      show('scenario', `${size} · Seed ${seed}`);
      show('count', fmt.format(count) + (lotTrips ? ' walker' : ' shape') + (count === 1 ? '' : 's'));
      show('build', `${message.build} · Node ${message.runtime}`);
      for (const id of ['pause', 'export', 'settings', 'edit']) button(id).disabled = false;
      el('delays').classList.remove('tracking');
      for (const id of ['longest', 'current-stall', 'peak-stall']) delay(id, 0, 0);
      el('goal').title = '';
      for (const id of ['fps', 'received', 'gap', 'moving', 'visiting', 'off-pavement', 'crossings', 'unmarked', 'arrivals', 'completed',
        'blocked', 'goal', 'trips', 'position', 'blocker']) show(id, '—');
      setPaused(message.paused);
      document.body.classList.add('live');
      hint(prompt);
      break;
    }
    case 'state':
      setPaused(message.paused);
      show('tick', fmt.format(message.tick));
      break;
    case 'stats':
      stats(message.stats);
      break;
    case 'focus':
      if (message.entity !== selected) break;
      route = message.route;
      waiting = message.waitTicks;
      visiting = message.visitingTicks ?? 0;
      stalled = message.stallTicks ?? 0;
      const point = coords(message.goal.x, message.goal.z);
      show('goal', message.destinationLot ? 'Lot ' + String(message.destinationLot).padStart(2, '0') : point);
      el('goal').title = message.destinationLot ? point : '';
      show('trips', message.trips);
      status();
      break;
    case 'error':
      if (editor.isOpen()) editor.error(message.message);
      hint(message.message, true);
      break;
    case 'accepted':
      hint(`Shape #${message.entity} redirected at tick ${fmt.format(message.tick)}`);
      break;
    case 'recording': {
      const { recording } = message;
      recording.performance.client = meter.report(recording.stopTick, paused);
      const link = document.createElement('a');
      link.download = `simisland-${recording.scenario.layout}-${recording.scenario.seed}-tick-${recording.stopTick}.json`;
      link.href = URL.createObjectURL(new Blob([JSON.stringify(recording, null, 2)], { type: 'application/json' }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 15000);
      hint(`Replay and performance exported through tick ${fmt.format(recording.stopTick)}`);
      break;
    }
  }
}

function connect() {
  socket = new WebSocket(`ws://${location.host}/live`);
  socket.binaryType = 'arraybuffer';
  socket.onmessage = event => {
    if (event.data instanceof ArrayBuffer) return pose(event.data);
    const message: ServerMessage = JSON.parse(event.data);
    if (message.type !== 'recording') meter.packet(event.data.length);
    receive(message);
  };
  socket.onclose = () => {
    runId = 0;
    editor.setConnected(false);
    current = previous = undefined;
    for (const id of ['settings', 'edit', 'step', 'pause', 'export', 'focus', 'longest', 'current-stall', 'peak-stall']) button(id).disabled = true;
    document.body.classList.remove('live');
    show('connection', 'Offline');
    el('status').classList.remove('visiting', 'stalled');
    show('status', 'Offline');
    hint('Connection lost. Retrying…', true);
    window.setTimeout(connect, 1500);
  };
}

connect();
requestAnimationFrame(frame);
