import { createEditor } from './editor.js';
import { starterMap, type IslandMap } from './map.js';
import { createScene } from './scene.js';
import { decodePose } from './poses.js';
import { BrowserMeter } from './telemetry.js';
import { HZ, type ServerMessage, type Stats } from './protocol.js';
import type { Point } from './world.js';

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const input = (id: string) => el(id) as HTMLInputElement;
const dialog = el('options') as HTMLDialogElement;
const layout = el('layout') as HTMLSelectElement;
const fmt = new Intl.NumberFormat('en-US');
function show(id: string, value: string | number) {
  const element = el(id);
  if (element.textContent !== String(value)) element.textContent = String(value);
}
const coords = (x: number, z: number) => `${x.toFixed(1)}, ${z.toFixed(1)}`;
const wait = (ticks: number) => (ticks / HZ).toFixed(2) + ' s';
const prompt = 'Click a shape, then its destination · Scroll to zoom · Drag to pan';

let scene: ReturnType<typeof createScene> | undefined;
let socket: WebSocket;
let runId = 0, selected = 1, longest = 0, arrival = 0, hintTimer = 0;
let paused = false;
let waiting = 0;
let current: ReturnType<typeof decodePose> | undefined;
let previous: typeof current;
let display: Float32Array = new Float32Array(0);
let route: Point[] = [];
let meter = new BrowserMeter();
let islandMap = starterMap();
let activeLayout = 'island';
let seed = 42, population = 1000, draftRun = 0;
let applying: IslandMap | undefined;
const editor = createEditor(map => {
  if (!runId || draftRun !== runId) {
    editor.error('The run changed. Save this draft, reopen the editor and load it to apply.');
    return;
  }
  applying = map;
  send('reset', { scenario: { version: 2, layout: 'island', map, seed, count: population } });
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
  selected = entity;
  input('entity').value = String(entity);
  route = [];
  updateInspector(current);
  send('select', { entity });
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

function setPaused(value: boolean) {
  if (paused !== value) meter.pauseChanged();
  paused = value;
  previous = undefined;
  show('pause', paused ? 'Resume' : 'Pause');
  button('step').disabled = !paused;
  show('connection', paused ? 'Paused' : 'Live');
  show('status', paused ? 'Paused' : waiting ? 'Waiting ' + wait(waiting) : 'Moving');
}

el('find').onsubmit = event => {
  event.preventDefault();
  input('entity').blur();
  select(input('entity').valueAsNumber, true);
};
button('longest').onclick = () => select(longest, true);
button('pause').onclick = () => send(paused ? 'resume' : 'pause');
button('step').onclick = () => send('step');
button('export').onclick = () => send('export');
button('fit').onclick = () => scene?.reset();
button('island').onclick = () => scene?.island();
button('edit').onclick = () => {
  draftRun = runId;
  applying = undefined;
  editor.open(islandMap);
};
input('path').onchange = input('collision').onchange = overlays;
button('settings').onclick = () => {
  layout.value = activeLayout;
  input('seed').value = String(seed);
  input('population').value = String(population);
  dialog.showModal();
};
button('cancel').onclick = () => dialog.close();
el('configure').onsubmit = event => {
  event.preventDefault();
  send('reset', { scenario: { version: 2, layout: layout.value,
    map: layout.value === 'island' ? islandMap : undefined,
    seed: input('seed').valueAsNumber, count: input('population').valueAsNumber } });
  dialog.close();
};
button('toggle').onclick = () => {
  const panel = el('performance');
  panel.hidden = !panel.hidden;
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

function stats(s: Stats) {
  show('hz', s.hz.toFixed(1));
  show('published', s.sentHz.toFixed(1));
  show('cost', `${s.meanMs.toFixed(2)} / ${s.p99Ms.toFixed(2)} ms`);
  show('late', fmt.format(s.late));
  show('moving', fmt.format(s.moving));
  show('blocked', fmt.format(s.blocked));
  show('completed', fmt.format(s.completed));
  show('arrivals', fmt.format(s.distinctArrivals));
  show('rss', Math.round(s.rssMiB) + ' MiB');
  show('clients', s.clients + (s.clients === 1 ? ' client' : ' clients'));
  longest = s.longestWaitId;
  show('longest', longest ? `#${longest} · ${wait(s.longestWaitTicks)}` : '—');
  button('longest').disabled = !longest;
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
  show('blocker', blocker === -1 ? 'Wall' : blocker ? '#' + blocker : '—');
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
      seed = message.scenario.seed;
      population = count;
      if (map) islandMap = map;
      if (editor.isOpen()) {
        if (applying && JSON.stringify(applying) === JSON.stringify(map)) editor.close();
        else {
          draftRun = 0;
          editor.error('The shared run changed. Save this draft before reopening the editor.');
        }
      }
      applying = undefined;
      button('island').hidden = !map;
      show('fit', map ? 'District' : 'Fit view');
      const { minX, maxX, minZ, maxZ } = message.world.bounds;
      meter = new BrowserMeter();
      current = previous = undefined;
      selected = 1;
      waiting = 0;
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
        scene = createScene(el('board'), message.world, count, select, move);
      } catch (error) {
        scene = undefined;
        console.error(error);
        show('hint', 'Could not start WebGL 2. Check browser hardware acceleration.');
        return;
      }
      overlays();
      show('title', map ? 'Island district' : layout.selectedOptions[0].text);
      const size = map ? `1 km² · ${map.roads.length} street${map.roads.length === 1 ? '' : 's'} · ${map.lots.length} lot${map.lots.length === 1 ? '' : 's'}`
        : `${maxX - minX} × ${maxZ - minZ} m`;
      show('scenario', `${size} · Seed ${seed}`);
      show('count', fmt.format(count) + (count === 1 ? ' shape' : ' shapes'));
      show('build', `${message.build} · Node ${message.runtime}`);
      for (const id of ['pause', 'export', 'settings', 'edit']) button(id).disabled = false;
      for (const id of ['fps', 'received', 'gap']) show(id, '—');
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
      show('goal', coords(message.goal.x, message.goal.z));
      show('trips', message.trips);
      show('status', paused ? 'Paused' : waiting ? 'Waiting ' + wait(waiting) : 'Moving');
      break;
    case 'error':
      if (editor.isOpen()) editor.error(message.message);
      applying = undefined;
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
    runId = draftRun = 0;
    applying = undefined;
    if (editor.isOpen()) editor.error('Disconnected. Save your draft before reopening the editor.');
    current = previous = undefined;
    for (const id of ['settings', 'edit', 'step', 'pause', 'export', 'focus', 'longest']) button(id).disabled = true;
    document.body.classList.remove('live');
    show('connection', 'Offline');
    show('status', 'Offline');
    hint('Connection lost. Retrying…', true);
    window.setTimeout(connect, 1500);
  };
}

connect();
requestAnimationFrame(frame);
